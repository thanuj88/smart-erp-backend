const bcrypt = require('bcryptjs');
const { getAuthRepository } = require('../repositories/factory');
const authConfig = require('../config/auth');
const { ROLES, normalizeRole, userHasAnyPermission, PERMISSIONS } = require('../config/permissions');
const permissionService = require('../services/permissionService');
const tenantSettingsService = require('../services/tenantSettingsService');
const { logAuthEvent } = require('../services/auditService');
const tokenService = require('../services/tokenService');
const { verifyCaptcha } = require('../utils/captcha');
const mailer = require('../services/mailer');
const { loginChallengeFailure, needsCaptcha, isMobileClient } = require('../utils/loginChallenge');
const { phoneValidationMessage, toE164, getCountry } = require('../utils/phone');
const { pinProblem } = require('../utils/pin');
const { resolveModules } = require('../config/businessTypes');
const planAccessService = require('../services/planAccessService');
const { venueProfile } = require('../config/venueTypes');
const { seedStarterSafely } = require('../services/venueStarterService');

function clientMeta(req) {
  return {
    // req.ip honours X-Forwarded-For only for proxies listed in TRUST_PROXY. Never read the header here.
    ipAddress: req.ip,
    userAgent: req.headers['user-agent'],
    deviceName: req.body.deviceName || req.headers['x-device-name'],
    deviceInfo: req.body.deviceInfo,
  };
}

async function formatUserResponse(user, trialEndsAt) {
  const role = normalizeRole(user.role);
  const permissions = await permissionService.getPermissionsForRole(role);
  let tenantSlug = null;
  let tenantSettings = null;
  let currency = null;
  let businessType = 'retail';
  let venueType = null;
  let venue = null;
  let modules = resolveModules({});
  let features = [];
  if (user.tenant_id) {
    features = await planAccessService.featuresForTenant(user.tenant_id);
    const meta = await getAuthRepository().getTenantMeta(user.tenant_id);
    tenantSlug = meta?.slug || null;
    businessType = meta?.business_type || 'retail';
    venueType = meta?.venue_type || null;
    venue = venueProfile(meta || {});
    modules = resolveModules(meta || {});
    tenantSettings = await tenantSettingsService.getForTenant(user.tenant_id);
    currency = tenantSettings.currency;
  }
  const credentialSource =
    user.pin_hash !== undefined
      ? user
      : await getAuthRepository().findUserWithPassword(user.id, user.tenant_id);
  return {
    id: user.id,
    username: user.username,
    email: user.email,
    fullName: user.full_name,
    role,
    tenantId: user.tenant_id,
    tenantSlug,
    branchId: user.branch_id,
    permissions,
    trialEndsAt: trialEndsAt || null,
    currency,
    tenantSettings,
    businessType,
    venueType,
    venueProfile: venue,
    modules,
    features,
    hasPin: Boolean(credentialSource?.pin_hash),
  };
}

async function issueTokenPair(user, req, trialEndsAt) {
  const role = normalizeRole(user.role);
  const permissions = await permissionService.getPermissionsForRole(role);
  const accessToken = tokenService.signAccessToken(user, trialEndsAt, permissions);
  const refreshToken = tokenService.signRefreshToken(user);
  await tokenService.storeRefreshToken(user.id, refreshToken, clientMeta(req));
  return { accessToken, refreshToken };
}

async function assertAccountActive(user, tenantId) {
  if (user.deleted_at) {
    return 'Account not found';
  }
  if (user.locked_until && new Date(user.locked_until) > new Date()) {
    return 'Account temporarily locked. Try again later.';
  }
  if (user.role !== ROLES.SUPER_ADMIN) {
    const tenant = tenantId ? await getAuthRepository().getTenantMeta(tenantId) : null;
    if (tenant?.status === 'deleted') {
      return 'This tenant has been deleted. A platform administrator can restore it.';
    }
    const isActive =
      user.is_active === 1 || user.is_active === true || user.is_active === '1';
    if (!isActive || !user.email_verified_at) {
      return 'Please verify your email before signing in.';
    }
    if (tenantId && (await getAuthRepository().isTrialExpired(tenantId))) {
      return 'Your free trial has expired. Please upgrade your subscription.';
    }
  }
  return null;
}

const register = async (req, res) => {
  try {
    const {
      email,
      password,
      fullName,
      businessName,
      captchaToken,
      country,
      phone,
      businessType,
      venueType,
      enabledModules,
    } = req.body;

    if (!email || !password || !fullName || !businessName) {
      return res.status(400).json({ error: 'Email, password, full name, and business name are required' });
    }
    if (password.length < 8) {
      return res.status(400).json({ error: 'Password must be at least 8 characters' });
    }

    const selectedCountry = getCountry(country);
    const phoneError = phoneValidationMessage(phone, selectedCountry.code);
    if (phoneError) {
      return res.status(400).json({ error: phoneError });
    }

    // An account that can never be verified is a dead end. Refuse before creating anything.
    if (!mailer.isConfigured() && !authConfig.exposeDevTokens) {
      console.error('Register refused: SMTP_HOST is not configured, so verification email cannot be sent.');
      return res.status(503).json({ error: 'Sign-up is temporarily unavailable. Please try again later.' });
    }

    const captchaOk = await verifyCaptcha(captchaToken);
    if (!captchaOk) {
      return res.status(400).json({ error: 'CAPTCHA verification failed' });
    }

    const existingEmail = await getAuthRepository().findUserByUsernameOrEmail(email);
    if (existingEmail) {
      return res.status(409).json({ error: 'An account with this email already exists' });
    }

    const passwordHash = await bcrypt.hash(password, authConfig.bcryptRounds);
    let registered;
    try {
      registered = await getAuthRepository().registerTenantOwner({
        businessName,
        fullName,
        email,
        passwordHash,
        phone: toE164(phone, selectedCountry.code),
        countryCode: selectedCountry.code,
        businessType,
        venueType,
        enabledModules,
      });
    } catch (error) {
      if (error.status) return res.status(error.status).json({ error: error.message });
      throw error;
    }
    const { userId, tenantId } = registered;
    await seedStarterSafely(tenantId, registered.businessType, registered.venueType);

    await tenantSettingsService.updateForTenant(tenantId, {
      businessName,
      countryCode: selectedCountry.code,
    });

    const rawVerifyToken = tokenService.generateSecureToken();
    await getAuthRepository().createVerificationToken(userId, rawVerifyToken, tenantId);

    await logAuthEvent({
      tenantId: null,
      userId,
      eventType: 'REGISTER',
      eventData: { email },
      ...clientMeta(req),
    });

    const verifyUrl = `${process.env.APP_URL || 'http://localhost:3000'}/verify-email?token=${rawVerifyToken}`;
    if (authConfig.exposeDevTokens) {
      console.log(`[DEV] Email verification link: ${verifyUrl}`);
    }
    if (mailer.isConfigured()) {
      try {
        await mailer.sendVerificationEmail({ to: email, name: fullName, url: verifyUrl });
      } catch (mailError) {
        console.error('Verification email failed:', mailError.message);
        return res.status(502).json({
          error:
            'Your account was created but we could not send the verification email. Request a new one from the sign-in page.',
          code: 'VERIFICATION_EMAIL_FAILED',
        });
      }
    }

    res.status(201).json({
      message: 'Registration successful. Please verify your email to activate your account.',
      ...(authConfig.exposeDevTokens ? { verificationToken: rawVerifyToken, verifyUrl } : {}),
    });
  } catch (error) {
    console.error('Register error:', error);
    res.status(500).json({ error: 'Server error during registration' });
  }
};

const verifyEmail = async (req, res) => {
  try {
    const token = req.query.token || req.body.token;
    if (!token) {
      return res.status(400).json({ error: 'Verification token is required' });
    }
    const row = await getAuthRepository().consumeVerificationToken(token);
    if (!row) {
      return res.status(400).json({ error: 'Invalid or expired verification token' });
    }
    await logAuthEvent({
      userId: row.user_id,
      eventType: 'EMAIL_VERIFIED',
      ...clientMeta(req),
    });
    res.json({ message: 'Email verified successfully. You can now sign in.' });
  } catch (error) {
    console.error('Verify email error:', error);
    res.status(500).json({ error: 'Server error' });
  }
};

const resendVerification = async (req, res) => {
  const generic = { message: 'If this account is waiting for verification, a new email has been sent.' };
  try {
    const { email } = req.body;
    if (!email) {
      return res.status(400).json({ error: 'Email is required' });
    }
    const user = await getAuthRepository().findUserByUsernameOrEmail(email);
    const isOwnerAwaitingVerification =
      user && user.email && !user.email_verified_at && normalizeRole(user.role) === ROLES.TENANT_ADMIN;
    if (isOwnerAwaitingVerification) {
      const rawVerifyToken = tokenService.generateSecureToken();
      await getAuthRepository().createVerificationToken(user.id, rawVerifyToken, user.tenant_id);
      const verifyUrl = `${process.env.APP_URL || 'http://localhost:3000'}/verify-email?token=${rawVerifyToken}`;
      if (authConfig.exposeDevTokens) {
        console.log(`[DEV] Email verification link: ${verifyUrl}`);
      }
      if (mailer.isConfigured()) {
        try {
          await mailer.sendVerificationEmail({ to: user.email, name: user.full_name, url: verifyUrl });
        } catch (mailError) {
          console.error('Verification email failed:', mailError.message);
        }
      }
    }
    res.json(generic);
  } catch (error) {
    console.error('Resend verification error:', error);
    res.status(500).json({ error: 'Server error' });
  }
};

const login = async (req, res) => {
  try {
    const { email, password, tenantId, captchaToken } = req.body;

    if (!email || !password) {
      return res.status(400).json({ error: 'Email and password are required' });
    }

    const user = await getAuthRepository().findUserByUsernameOrEmail(email, tenantId || null);
    if (!user) {
      return res.status(401).json({ error: 'Invalid credentials' });
    }

    const blockReason = await assertAccountActive(user, user.tenant_id);
    if (blockReason) {
      return res.status(403).json({ error: blockReason });
    }

    const challenge = await loginChallengeFailure(user, captchaToken, process.env, { mobile: isMobileClient(req) });
    if (challenge) {
      return res.status(400).json(challenge);
    }

    const credentials = await getAuthRepository().findUserWithPassword(user.id, user.tenant_id);
    if (!credentials?.password) {
      return res.status(401).json({ error: 'Invalid credentials' });
    }

    const isValid = await bcrypt.compare(password, credentials.password);
    if (!isValid) {
      await getAuthRepository().recordFailedLogin(user.id);
      await logAuthEvent({
        tenantId: user.tenant_id,
        userId: user.id,
        eventType: 'LOGIN_FAILED',
        ...clientMeta(req),
      });
      return res.status(401).json({
        error: 'Invalid credentials',
        ...(needsCaptcha((user.failed_login_attempts || 0) + 1) ? { captchaRequired: true } : {}),
      });
    }

    await getAuthRepository().clearFailedLogins(user.id);
    const trial = user.tenant_id ? await getAuthRepository().getTrialForTenant(user.tenant_id) : null;
    const { accessToken, refreshToken } = await issueTokenPair(user, req, trial?.ends_at);

    await logAuthEvent({
      tenantId: user.tenant_id,
      userId: user.id,
      eventType: 'LOGIN_SUCCESS',
      ...clientMeta(req),
    });

    res.json({
      token: accessToken,
      accessToken,
      refreshToken,
      user: await formatUserResponse(user, trial?.ends_at),
    });
  } catch (error) {
    console.error('Login error:', error);
    res.status(500).json({ error: 'Server error during login' });
  }
};

const loginPin = async (req, res) => {
  try {
    const { email, pin, tenantId, branchId, captchaToken } = req.body;
    if (!email || !pin) {
      return res.status(400).json({ error: 'Email and PIN are required' });
    }

    const user = await getAuthRepository().findUserForPinLogin(email, tenantId, branchId);
    if (!user) {
      return res.status(401).json({ error: 'Invalid credentials' });
    }

    const blockReason = await assertAccountActive(user, user.tenant_id);
    if (blockReason) {
      return res.status(403).json({ error: blockReason });
    }

    const challenge = await loginChallengeFailure(user, captchaToken, process.env, { mobile: isMobileClient(req) });
    if (challenge) {
      return res.status(400).json(challenge);
    }

    const credentials = await getAuthRepository().findUserWithPassword(user.id, user.tenant_id);
    const pinOk = await tokenService.comparePin(pin, credentials?.pin_hash);
    if (!pinOk) {
      await getAuthRepository().recordFailedLogin(user.id);
      return res.status(401).json({
        error: 'Invalid PIN',
        ...(needsCaptcha((user.failed_login_attempts || 0) + 1) ? { captchaRequired: true } : {}),
      });
    }

    await getAuthRepository().clearFailedLogins(user.id);
    const trial = user.tenant_id ? await getAuthRepository().getTrialForTenant(user.tenant_id) : null;
    const { accessToken, refreshToken } = await issueTokenPair(user, req, trial?.ends_at);

    await logAuthEvent({
      tenantId: user.tenant_id,
      userId: user.id,
      eventType: 'PIN_LOGIN_SUCCESS',
      ...clientMeta(req),
    });

    res.json({
      token: accessToken,
      accessToken,
      refreshToken,
      user: await formatUserResponse(user, trial?.ends_at),
    });
  } catch (error) {
    console.error('PIN login error:', error);
    res.status(500).json({ error: 'Server error during PIN login' });
  }
};

const refresh = async (req, res) => {
  try {
    const { refreshToken } = req.body;
    if (!refreshToken) {
      return res.status(400).json({ error: 'Refresh token is required' });
    }

    let decoded;
    try {
      decoded = tokenService.verifyRefreshToken(refreshToken);
    } catch {
      return res.status(401).json({ error: 'Invalid refresh token' });
    }

    const stored = await tokenService.findRefreshToken(refreshToken);
    if (!stored || stored.user_id !== decoded.sub) {
      return res.status(401).json({ error: 'Refresh token revoked or expired' });
    }

    const user = await getAuthRepository().findUserWithPassword(stored.user_id);
    const blockReason = await assertAccountActive(user, user.tenant_id);
    if (blockReason) {
      return res.status(403).json({ error: blockReason });
    }

    // Belt and braces for a refresh that was in flight while the password changed.
    if (
      user.password_changed_at &&
      new Date(stored.created_at || stored.createdAt) < new Date(user.password_changed_at)
    ) {
      return res.status(401).json({ error: 'Refresh token revoked or expired' });
    }

    await tokenService.revokeRefreshToken(refreshToken);
    const trial = user.tenant_id ? await getAuthRepository().getTrialForTenant(user.tenant_id) : null;
    const tokens = await issueTokenPair(user, req, trial?.ends_at);

    res.json({
      token: tokens.accessToken,
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken,
      user: await formatUserResponse(user, trial?.ends_at),
    });
  } catch (error) {
    console.error('Refresh error:', error);
    res.status(500).json({ error: 'Server error' });
  }
};

const logout = async (req, res) => {
  try {
    const { refreshToken } = req.body;
    if (refreshToken) {
      await tokenService.revokeRefreshToken(refreshToken);
    }
    await logAuthEvent({
      tenantId: req.user?.tenantId,
      userId: req.user?.id,
      eventType: 'LOGOUT',
      ...clientMeta(req),
    });
    res.json({ message: 'Logged out successfully' });
  } catch (error) {
    res.status(500).json({ error: 'Server error' });
  }
};

const forgotPassword = async (req, res) => {
  try {
    const { email, captchaToken } = req.body;
    if (!email) {
      return res.status(400).json({ error: 'Email is required' });
    }

    if (!(await verifyCaptcha(captchaToken))) {
      return res.status(400).json({ error: 'CAPTCHA verification failed' });
    }

    const user = await getAuthRepository().findUserByUsernameOrEmail(email);
    if (user && user.email) {
      const rawToken = tokenService.generateSecureToken();
      await getAuthRepository().createPasswordResetToken(user.id, rawToken, user.tenant_id);
      const resetUrl = `${process.env.APP_URL || 'http://localhost:3000'}/reset-password?token=${rawToken}`;
      if (authConfig.exposeDevTokens) {
        console.log(`[DEV] Password reset link: ${resetUrl}`);
      }
      if (mailer.isConfigured()) {
        try {
          await mailer.sendPasswordResetEmail({ to: user.email, name: user.full_name, url: resetUrl });
        } catch (mailError) {
          // Same response either way, so the endpoint cannot be used to learn which emails exist.
          console.error('Password reset email failed:', mailError.message);
        }
      } else if (!authConfig.exposeDevTokens) {
        console.error('Password reset requested but SMTP_HOST is not configured; no email was sent.');
      }
      await logAuthEvent({
        tenantId: user.tenant_id,
        userId: user.id,
        eventType: 'PASSWORD_RESET_REQUESTED',
        ...clientMeta(req),
      });
    }

    res.json({
      message: 'If an account exists for this email, a reset link has been sent.',
      ...(authConfig.exposeDevTokens && user
        ? { resetToken: 'check server console in development' }
        : {}),
    });
  } catch (error) {
    console.error('Forgot password error:', error);
    res.status(500).json({ error: 'Server error' });
  }
};

const resetPassword = async (req, res) => {
  try {
    const { token, newPassword } = req.body;
    if (!token || !newPassword) {
      return res.status(400).json({ error: 'Token and new password are required' });
    }
    if (newPassword.length < 8) {
      return res.status(400).json({ error: 'Password must be at least 8 characters' });
    }

    const row = await getAuthRepository().consumePasswordResetToken(token);
    if (!row) {
      return res.status(400).json({ error: 'Invalid or expired reset token' });
    }

    const hash = await bcrypt.hash(newPassword, authConfig.bcryptRounds);
    // updatePassword also revokes every refresh token for this user.
    await getAuthRepository().updatePassword(row.user_id, hash);

    await logAuthEvent({
      userId: row.user_id,
      eventType: 'PASSWORD_RESET',
      ...clientMeta(req),
    });

    res.json({ message: 'Password reset successfully. You can sign in with your new password.' });
  } catch (error) {
    console.error('Reset password error:', error);
    res.status(500).json({ error: 'Server error' });
  }
};

const setPin = async (req, res) => {
  try {
    const problem = pinProblem(req.body?.pin);
    if (problem) {
      return res.status(400).json({ error: problem });
    }

    const user = await getAuthRepository().findUserWithPassword(req.user.id, req.user.tenantId);
    if (!user) {
      return res.status(404).json({ error: 'User not found' });
    }
    const role = normalizeRole(user.role);
    if (role !== ROLES.TENANT_ADMIN) {
      return res.status(403).json({ error: 'Only a store admin can add the tenant PIN' });
    }
    if (user.pin_hash) {
      return res.status(409).json({ error: 'A PIN is already set' });
    }

    await getAuthRepository().setUserPin(user.id, await tokenService.hashPin(req.body.pin));
    res.json({ hasPin: true });
  } catch (error) {
    console.error('Set PIN error:', error);
    res.status(500).json({ error: 'Server error' });
  }
};

const getProfile = async (req, res) => {
  try {
    const user = await getAuthRepository().findUserById(req.user.id, req.user.tenantId);
    if (!user) {
      return res.status(404).json({ error: 'User not found' });
    }
    const trial = user.tenant_id ? await getAuthRepository().getTrialForTenant(user.tenant_id) : null;
    res.json(await formatUserResponse(user, trial?.ends_at));
  } catch (error) {
    console.error('Get profile error:', error);
    res.status(500).json({ error: 'Server error' });
  }
};

const changePassword = async (req, res) => {
  try {
    const { currentPassword, newPassword } = req.body;
    if (!currentPassword || !newPassword) {
      return res.status(400).json({ error: 'Current and new password are required' });
    }
    if (newPassword.length < 8) {
      return res.status(400).json({ error: 'New password must be at least 8 characters' });
    }

    const user = await getAuthRepository().findUserWithPassword(req.user.id, req.user.tenantId);
    const isValid = await bcrypt.compare(currentPassword, user.password);
    if (!isValid) {
      return res.status(401).json({ error: 'Current password is incorrect' });
    }

    const hash = await bcrypt.hash(newPassword, authConfig.bcryptRounds);
    await getAuthRepository().updatePassword(req.user.id, hash);

    await logAuthEvent({
      tenantId: user.tenant_id,
      userId: user.id,
      eventType: 'PASSWORD_CHANGED',
      ...clientMeta(req),
    });

    // Every other session was just signed out. Hand this device a fresh pair so the
    // person who changed the password is not logged out with the rest.
    const trial = user.tenant_id ? await getAuthRepository().getTrialForTenant(user.tenant_id) : null;
    const tokens = await issueTokenPair(user, req, trial?.ends_at);

    res.json({
      message: 'Password updated successfully',
      token: tokens.accessToken,
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken,
    });
  } catch (error) {
    console.error('Change password error:', error);
    res.status(500).json({ error: 'Server error' });
  }
};

const listSessions = async (req, res) => {
  try {
    const sessions = await tokenService.listUserSessions(req.user.id);
    res.json(sessions);
  } catch (error) {
    res.status(500).json({ error: 'Server error' });
  }
};

const revokeSession = async (req, res) => {
  try {
    await tokenService.revokeRefreshTokenById(req.params.id, req.user.id);
    res.json({ message: 'Session revoked' });
  } catch (error) {
    res.status(500).json({ error: 'Server error' });
  }
};

const listBranches = async (req, res) => {
  try {
    const isPlatform = userHasAnyPermission(req.user?.permissions, [PERMISSIONS.PLATFORM_MANAGE]);
    const ownTenant = req.user?.tenantId;
    const requested = req.query.tenantId;

    let tenantId = ownTenant;
    if (isPlatform) {
      if (requested == null || requested === '') {
        return res.status(400).json({ error: 'tenantId is required for branch listing' });
      }
      tenantId = requested;
    } else if (requested != null && requested !== '' && String(requested) !== String(ownTenant)) {
      return res.status(403).json({ error: 'You can only list branches of your own shop' });
    }
    if (tenantId == null || tenantId === '') {
      return res.status(400).json({ error: 'tenantId is required for branch listing' });
    }
    const branches = await getAuthRepository().listBranchesForTenant(tenantId);
    res.json(branches);
  } catch (error) {
    res.status(500).json({ error: 'Server error' });
  }
};

module.exports = {
  register,
  verifyEmail,
  resendVerification,
  login,
  loginPin,
  refresh,
  logout,
  forgotPassword,
  resetPassword,
  getProfile,
  setPin,
  changePassword,
  listSessions,
  revokeSession,
  listBranches,
};
