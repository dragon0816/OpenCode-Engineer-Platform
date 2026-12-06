import assert from 'node:assert/strict';

export const knowledgeStorePath = 'packages/knowledge/src/store.ts';

export function historicalKnowledgeStore(source: string) {
  const latestVersion = 'export const knowledgeSchemaVersion = liveBlobIndexVersion;';
  const sliceMigration = /^          if \(version < vaultClassificationsVersion\) \{[\s\S]*?^          }$/m;
  const ownershipMigration = /^          if \(version < biOwnershipVersion\) \{[\s\S]*?^          verifyCardDecisions\(this\.db\);\n/m;
  const conversionMigration = /^          if \(version < conversionReviewVersion\) \{[\s\S]*?^          }\n/m;
  const introductionMigration = /^          if \(version < knowledgeIntroductionVersion\) \{[\s\S]*?^          }\n/m;
  const deletionMigration = /^          if \(version < biWorkingDeletionVersion\) \{[\s\S]*?^          }\n/m;
  const gitMigration = /^          if \(version < gitEditionsVersion\) \{[\s\S]*?^          }\n/m;
  const artifactMigration = /^          if \(version < conversionArtifactsVersion\) \{[\s\S]*?^          }\n/m;
  const liveIndexMigration = /^          if \(version < liveSourceIndexVersion\) \{[\s\S]*?^          }\n/m;
  const liveBlobMigration = /^          if \(version < liveBlobIndexVersion\) \{[\s\S]*?^          }\n/m;
  assert.ok(source.includes('const vaultClassificationsVersion = 2;'));
  assert.ok(source.includes(latestVersion));
  assert.ok(source.includes('if (version > knowledgeSchemaVersion)'));
  assert.match(source, sliceMigration);
  assert.match(source, ownershipMigration);
  assert.match(source, conversionMigration);
  assert.match(source, introductionMigration);
  assert.match(source, deletionMigration);
  assert.match(source, gitMigration);
  assert.match(source, artifactMigration);
  assert.match(source, liveIndexMigration);
  assert.match(source, liveBlobMigration);
  // Preserve the historical reader and writer for the pinned v1 DDL.
  return source.replace(latestVersion, 'export const knowledgeSchemaVersion = 1;')
    .replace(ownershipMigration, '')
    .replace(conversionMigration, '')
    .replace(introductionMigration, '')
    .replace(deletionMigration, '')
    .replace(gitMigration, '')
    .replace(artifactMigration, '')
    .replace(liveIndexMigration, '')
    .replace(liveBlobMigration, '')
    .replace(sliceMigration, "          if (version === 0) this.db.exec(`PRAGMA user_version=${knowledgeSchemaVersion}`);");
}
