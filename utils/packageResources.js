function linkedResourceIds(pkg) {
  return (pkg?.resource_ids || []).map(String).filter(Boolean);
}

/** A package can be sold on a resource when it is linked to it, or when every linked resource is gone. */
function packageSoldOnResource(pkg, resourceId, resources) {
  const linked = linkedResourceIds(pkg);
  if (!linked.length) return true;
  if (linked.includes(String(resourceId))) return true;
  const known = new Set((resources || []).map((resource) => String(resource.id)));
  return linked.every((id) => !known.has(id));
}

/** Returns the package's new resource list after a resource is deleted, or null when it does not change. */
function resourceIdsAfterRemoval(pkg, removedId, remainingIds) {
  const linked = linkedResourceIds(pkg);
  if (!linked.includes(String(removedId))) return null;
  const next = linked.filter((id) => id !== String(removedId));
  return next.length ? next : (remainingIds || []).map(String);
}

module.exports = { linkedResourceIds, packageSoldOnResource, resourceIdsAfterRemoval };
