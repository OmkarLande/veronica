export type Role = "owner" | "admin" | "member";

/** A member's access to one project or database. */
export interface GrantInfo {
  kind: "project" | "database";
  id: string;
  level: string;
}

export interface Person {
  id: string;
  username: string;
  email: string;
  role: Role;
  grants: GrantInfo[];
  disabled: boolean;
  twoFactor: boolean;
  /** Whether you may change this person. */
  canChange: boolean;
  lastSeenAt: string;
  updatedAt: string;
}

export interface TeamInvite {
  id: string;
  name: string;
  email: string;
  kind: "join" | "reset";
  role: Role;
  grants: GrantInfo[];
  canCancel: boolean;
  createdBy: string;
  expiresAt: string;
}

export interface TeamResp {
  people: Person[];
  invites: TeamInvite[];
}

export interface MeInfo {
  user: string;
  id: string;
  role: Role;
  grants: GrantInfo[];
  twoFactor: boolean;
  /** The owner and admins can only open the setup page until two-factor login is on. */
  mustSetUp2fa: boolean;
  recoveryLeft: number;
  routing: boolean;
  publicUrl: string;
  dashboardDomain: string;
  hooksDomain: string;
}

export interface Stage {
  name: string;
  kind: string;
  status: "pending" | "running" | "success" | "failed" | "skipped" | "restored";
  started?: string;
  finished?: string;
  from: number;
  to: number;
  error?: string;
}

export interface Deployment {
  id: string;
  projectId: string;
  number: number;
  by?: string;
  branch?: string;
  ref?: string;
  envKeys?: string[];
  mode?: "image" | "compose";
  serverId?: string;
  pipeline?: string;
  stages: Stage[];
  trigger: string;
  commit: string;
  message: string;
  image: string;
  prevCommit?: string;
  status: "queued" | "running" | "success" | "failed" | "cancelled";
  error?: string;
  createdAt: string;
  finishedAt?: string;
}

export interface Project {
  id: string;
  name: string;
  repoUrl: string;
  branch: string;
  dockerfile: string;
  context: string;
  port: number;
  domain: string;
  /** compose service -> public domain (shown only; the project's server routes it) */
  domains?: Record<string, string>;
  testImage: string;
  testCommand: string;
  autoDeploy: boolean;
  /** Branches people with Deploy access may ship; absent = only branch. */
  deployBranches?: string[];
  healthUrl?: string;
  /** Image mode: container folder kept in a Docker volume across deploys. */
  dataPath?: string;
  /** Image mode: read-only file system, no capabilities, memory and log limits. */
  locked?: boolean;
  createdAt: string;
  serverId: string;
  mode: "image" | "compose";
  remoteDir: string;
  composeFile: string;
  services: string;
  hostSteps: boolean;
  builds: number;
  current: string;
  currentImage: string;
  hasGitToken: boolean;
  envKeys: string[];
  /** Overrides the global notification settings for this project; empty fields use the global ones. */
  notify?: ProjectNotify;
}

export interface ProjectNotify {
  /** event kind -> on; kinds not listed use the global switch */
  events?: Record<string, boolean>;
  template?: string;
}

export interface ProjectCommit {
  commit: string;
  message: string;
  at: string;
}

export interface ProjectDetailResp {
  project: Project;
  deployments: Deployment[];
  images: string[];
  commits: ProjectCommit[];
}

export interface OverviewResp {
  projects: number;
  services: number;
  deployments: Deployment[];
  dockerOk: boolean;
  dockerError?: string;
  containers: number;
  running: number;
}

export interface Service {
  id: string;
  name: string;
  template: string;
  domain: string;
  port: number;
  container: string;
  serverId: string;
  createdAt: string;
}

export interface TemplateField {
  key: string;
  label: string;
  default?: string;
  generate?: boolean;
  secret?: boolean;
}

export interface Template {
  id: string;
  name: string;
  description: string;
  category: string;
  port: number;
  public: boolean;
  fields: TemplateField[];
}

export interface DBConn {
  id: string;
  name: string;
  kind: "postgres" | "mysql";
  host: string;
  port: number;
  user: string;
  database: string;
  sslMode: string;
  readOnly: boolean;
  serverId: string;
  network: string;
  backupSchedule: "off" | "daily" | "weekly";
  backupHour: number;
  backupKeep: number;
  backupAccount?: string;
  lastBackupAt: string;
  createdAt: string;
  hasPassword: boolean;
}

export interface DBListResp {
  databases: DBConn[];
  s3: boolean;
}

export interface Backup {
  id: string;
  connId: string;
  trigger: string;
  location: "s3" | "local" | "";
  key: string;
  size: number;
  status: "running" | "success" | "failed";
  error?: string;
  createdAt: string;
}

export interface ServerItem {
  id: string;
  name: string;
  host: string;
  port: number;
  user: string;
  hostKeys?: string[];
  fingerprints?: string[];
  network: string;
  createdAt?: string;
  local?: boolean;
}

export interface ServersResp {
  publicKey: string;
  servers: ServerItem[];
  authorize: string;
}

export interface Container {
  id: string;
  name: string;
  image: string;
  state: string;
  status: string;
  ports: string;
  created: string;
  labels: string;
  cpu?: string;
  mem?: string;
}

export interface VercelProject {
  id: string;
  name: string;
  framework: string;
  repo: string;
  prodUrl: string;
  updatedAt: number;
  /** paused via Pause: Vercel isn't serving it until resumed */
  paused?: boolean;
}

export interface VercelDeployment {
  id: string;
  state: string;
  target: string;
  commit: string;
  message: string;
  branch: string;
  created: number;
  inspectorUrl?: string;
}

export type AccountKind = "vercel" | "render" | "storage" | "backup";
export type NotifyType = "webhook" | "discord" | "telegram" | "email";

export interface HealthCheck {
  key: string;
  kind: "url" | "container" | "server" | "db";
  name: string;
  status: "ok" | "down" | "pending";
  detail?: string;
  fails: number;
  since: string;
  lastRun: string;
}

export interface Account {
  id: string;
  kind: AccountKind;
  name: string;
  endpoint?: string;
  region?: string;
  bucket?: string;
  prefix?: string;
  accessKey?: string;
  teamId?: string;
  createdAt: string;
  hasSecret: boolean;
}

/** Where alerts go. The address and secret never leave the server. */
export interface NotifyChannel {
  id: string;
  projectId?: string;
  name: string;
  type: NotifyType;
  username?: string;
  sender?: string;
  target?: string;
  template?: string;
  hasEndpoint: boolean;
  hasSecret: boolean;
}

export interface VercelMigrationEnv {
  key: string;
  targets: string[] | null;
  readable: boolean;
  public: boolean;
}

export interface VercelMigrationPlan {
  id: string;
  name: string;
  framework: string;
  rootDirectory: string;
  buildCommand: string;
  installCommand: string;
  outputDirectory: string;
  nodeVersion: string;
  repoType: string;
  repo: string;
  productionBranch: string;
  suggestedName: string;
  repoUrl: string;
  branch: string;
  preset: "" | "nextjs" | "static" | "node";
  port: number;
  output: string;
  domains: string[] | null;
  env: VercelMigrationEnv[];
  missingEnv: string[];
  warnings: string[];
}

export interface RenderService {
  id: string;
  name: string;
  type: string;
  repo: string;
  branch: string;
  url: string;
  region: string;
  runtime: string;
  suspended: boolean;
  updatedAt: string;
  dashboardUrl: string;
}

export interface RenderDeploy {
  id: string;
  status: string;
  trigger: string;
  commit: string;
  message: string;
  createdAt: string;
  finishedAt: string;
}

export interface MCPApp {
  clientId: string;
  name: string;
  since: string;
  scope: string;
}

export interface MCPAppsResp {
  apps: MCPApp[];
  mcpUrl: string;
}

export interface AuditEntry {
  time: string;
  user: string;
  /** The MCP client the person worked through. Older entries have "mcp:<client>" as user instead. */
  client?: string;
  ip: string;
  action: string;
  target: string;
  detail: string;
}

export interface TopologyGraph {
  servers: ServerItem[];
  projects: Project[];
  services: Service[];
  databases: DBConn[];
}

export interface ContainerLink {
  project: Project | null;
  service: Service | null;
  databases: DBConn[];
  composeService: string;
  composeProject: string;
  isControlPlane: boolean;
  dbCandidate: "postgres" | "mysql" | null;
}

export interface SchemaColumn {
  name: string;
  type: string;
  nullable: boolean;
  pk: boolean;
}

export interface SchemaTable {
  schema: string;
  name: string;
  kind: string;
  rowEstimate?: number | null;
  columns: SchemaColumn[];
}

export interface QueryResultSet {
  kind: "rows" | "command";
  sql: string;
  ms: number;
  columns: { name: string; type: string }[];
  rows: (string | null)[][];
  rowCount: number;
  truncated?: boolean;
  command?: string;
  affected?: number | null;
  insertId?: string | number;
  info?: string;
}

export interface QueryError {
  message: string;
  statement?: number | null;
  line?: number;
  column?: number;
  code?: string;
  detail?: string;
  hint?: string;
  sql?: string;
}

export interface QueryResponse {
  ok: boolean;
  results: QueryResultSet[];
  notices?: string[];
  error?: QueryError;
}
