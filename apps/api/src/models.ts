import mongoose, { Schema, type InferSchemaType } from 'mongoose';

const serverSchema = new Schema(
  {
    name: { type: String, required: true },
    host: { type: String, required: true },
    port: { type: Number, default: 22 },
    username: { type: String, required: true },
    authType: { type: String, enum: ['key', 'password'], required: true },
    /** Encrypted private key or password. Never returned by the API. */
    secret: { type: String, required: true },
    /** Encrypted key passphrase, if any. */
    passphrase: { type: String },
    hostKey: {
      algorithm: String,
      fingerprint: String,
      trustedAt: Date,
    },
    privilege: { type: String, enum: ['unknown', 'root', 'sudo', 'sudo-password', 'none'], default: 'unknown' },
    lastConnectedAt: Date,
  },
  { timestamps: true },
);

const fileSchema = new Schema(
  {
    path: String,
    realPath: String,
    sha256: String,
    utf8: Boolean,
    text: String,
    loaded: Boolean,
    error: String,
  },
  { _id: false },
);

const snapshotSchema = new Schema(
  {
    serverId: { type: Schema.Types.ObjectId, ref: 'Server', index: true, required: true },
    startedAt: Date,
    finishedAt: Date,
    system: Schema.Types.Mixed,
    nginx: Schema.Types.Mixed,
    ports: Schema.Types.Mixed,
    files: [fileSchema],
    model: Schema.Types.Mixed,
    problems: [String],
    /** Who manages Nginx here (native / docker / panel) and whether VNM may modify it (FR-404). */
    environment: Schema.Types.Mixed,
    /** Certificate metadata only — never key material (FR-408/409). */
    certificates: Schema.Types.Mixed,
    /** Log files the configuration writes, with formats (FR-1201). */
    logs: Schema.Types.Mixed,
    logFormats: Schema.Types.Mixed,
  },
  { minimize: false },
);

const stepSchema = new Schema(
  {
    step: String,
    status: { type: String, enum: ['running', 'ok', 'warning', 'failed', 'skipped'] },
    detail: String,
    at: Date,
  },
  { _id: false },
);

const changeSchema = new Schema(
  {
    serverId: { type: Schema.Types.ObjectId, ref: 'Server', index: true, required: true },
    snapshotId: { type: Schema.Types.ObjectId, ref: 'Snapshot' },
    request: Schema.Types.Mixed,
    summary: String,
    diff: String,
    warnings: [String],
    /** Planned file writes: path, before (null = new file), after, symlink. */
    files: Schema.Types.Mixed,
    expected: Schema.Types.Mixed,
    /** Generic directive-level diff the change must produce (checked after writing). */
    expectedFacts: Schema.Types.Mixed,
    /** What else is affected (websites, pools, zones, scope) and the risk assessment. */
    impact: Schema.Types.Mixed,
    risk: Schema.Types.Mixed,
    /** SHA-256 of each file this change touches, taken when the preview was built (drift check). */
    baseHashes: Schema.Types.Mixed,
    status: { type: String, enum: ['previewed', 'running', 'applied', 'applied-with-warnings', 'partially-applied', 'failed', 'rolled-back', 'rollback-failed', 'cancelled'], default: 'previewed' },
    steps: [stepSchema],
    error: String,
    backupDir: String,
    restoreOf: { type: Schema.Types.ObjectId, ref: 'Change' },
    /** Text the operator must type to apply (server name for stop/restart, domain for delete). */
    confirmText: String,
    /** Certificate changes: current → new certificate (metadata only), for the review. */
    certificate: Schema.Types.Mixed,
    /** Multi-step changes (e.g. Let's Encrypt): file phases and a certbot phase, run in order. */
    phases: Schema.Types.Mixed,
    /** How many file phases were applied (for restoring a partially applied change). */
    appliedPhases: Number,
  },
  { timestamps: true, minimize: false },
);

const lockSchema = new Schema({
  serverId: { type: Schema.Types.ObjectId, unique: true, required: true },
  changeId: Schema.Types.ObjectId,
  expiresAt: Date,
});

export const Server = mongoose.model('Server', serverSchema);
export const Snapshot = mongoose.model('Snapshot', snapshotSchema);
export const Change = mongoose.model('Change', changeSchema);
export const Lock = mongoose.model('Lock', lockSchema);

export type ServerDoc = InferSchemaType<typeof serverSchema> & { _id: mongoose.Types.ObjectId };
export type Privilege = 'unknown' | 'root' | 'sudo' | 'sudo-password' | 'none';

/** Public view of a server: never includes credentials. */
export function publicServer(s: ServerDoc) {
  return {
    id: String(s._id),
    name: s.name,
    host: s.host,
    port: s.port,
    username: s.username,
    authType: s.authType,
    hasPassphrase: !!s.passphrase,
    hostKey: s.hostKey?.fingerprint ? { algorithm: s.hostKey.algorithm, fingerprint: s.hostKey.fingerprint, trustedAt: s.hostKey.trustedAt } : null,
    privilege: s.privilege,
    lastConnectedAt: s.lastConnectedAt,
  };
}
