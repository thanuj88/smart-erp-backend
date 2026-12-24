const { test } = require('node:test');
const assert = require('node:assert/strict');
const { packageSoldOnResource, resourceIdsAfterRemoval } = require('../utils/packageResources');

const playArea = { id: 'play', name: 'Play Area' };
const hall = { id: 'hall', name: 'Soft play hall' };

test('check-in keeps a package that is linked to the resource', () => {
  const pkg = { resource_ids: ['play'] };
  assert.equal(packageSoldOnResource(pkg, 'play', [playArea, hall]), true);
  assert.equal(packageSoldOnResource(pkg, 'hall', [playArea, hall]), false);
});

test('check-in shows a package whose only resource was deleted', () => {
  const pkg = { resource_ids: ['deleted-hall'] };
  assert.equal(packageSoldOnResource(pkg, 'play', [playArea]), true);
});

test('deleting a resource leaves the package on its other resources', () => {
  assert.deepEqual(resourceIdsAfterRemoval({ resource_ids: ['hall', 'play'] }, 'hall', ['play']), ['play']);
  assert.equal(resourceIdsAfterRemoval({ resource_ids: ['play'] }, 'hall', ['play']), null);
});

test('a package with no remaining resource is offered on the resources that are left', () => {
  assert.deepEqual(resourceIdsAfterRemoval({ resource_ids: ['hall'] }, 'hall', ['play']), ['play']);
});
