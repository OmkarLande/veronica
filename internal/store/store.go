// Package store keeps Veronica's state in a single JSON file.
// Secrets (git tokens, webhook secrets, env vars) are encrypted at rest.
package store

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/OmkarLande/veronica/internal/secure"
)

type Project struct {
	ID          string            `json:"id"`
	Name        string            `json:"name"` // slug; container is vero-<name>-<sha>
	RepoURL     string            `json:"repoUrl"`
	Branch      string            `json:"branch"`
	Dockerfile  string            `json:"dockerfile"`
	Context     string            `json:"context"`
	Preset      string            `json:"preset,omitempty"`       // nextjs | static | node: Dockerfile Veronica generates when the repo has none
	BuildCmd    string            `json:"buildCommand,omitempty"` // preset build command (default npm run build)
	OutputDir   string            `json:"outputDir,omitempty"`    // static preset: build output folder
	Port        int               `json:"port"`
	Domain      string            `json:"domain"`
	Domains     map[string]string `json:"domains,omitempty"` // compose service -> public domain (shown only; the server's proxy routes it)
	TestImage   string            `json:"testImage"`
	TestCommand string            `json:"testCommand"`
	AutoDeploy  bool              `json:"autoDeploy"`
	// DeployBranches are the branches someone with Deploy may ship; empty = Branch only.
	DeployBranches []string          `json:"deployBranches,omitempty"`
	HealthURL      string            `json:"healthUrl,omitempty"` // monitored every minute; any status below 400 is healthy
	DataPath       string            `json:"dataPath,omitempty"`  // image mode: container folder kept in a Docker volume across deploys
	Locked         bool              `json:"locked,omitempty"`    // image mode: run the containers with lockedArgs
	CreatedAt      time.Time         `json:"createdAt"`
	ServerID       string            `json:"serverId"`    // "" = local (this machine)
	Mode           string            `json:"mode"`        // "image" (Veronica builds/runs) | "compose" (git pull + compose up on the server)
	RemoteDir      string            `json:"remoteDir"`   // compose mode: repo checkout on the server
	ComposeFile    string            `json:"composeFile"` // compose mode: file inside RemoteDir (default docker-compose.yml)
	Services       string            `json:"services"`    // compose mode: optional space-separated services to rebuild
	HostSteps      bool              `json:"hostSteps"`   // allow veronica.yml "on: server" stages (host shell)
	Builds         int               `json:"builds"`      // build counter (#N)
	Current        string            `json:"current"`     // running container name
	CurrentImg     string            `json:"currentImage"`
	GitToken       string            `json:"-"`
	WebhookKey     string            `json:"-"`
	Env            map[string]string `json:"-"`
	Notify         ProjectNotify     `json:"notify"`
	CreatedBy      string            `json:"createdBy,omitempty"` // user ID
	UpdatedAt      time.Time         `json:"updatedAt"`
}

// ProjectNotify overrides the global notification settings for one project's events
// (builds, deploys, health). Empty fields fall back to the global settings. The project's
// own channels are notify accounts whose Project is its ID.
type ProjectNotify struct {
	Events   map[string]bool `json:"events,omitempty"`   // kind -> on; kinds not listed use the global switch
	Template string          `json:"template,omitempty"` // replaces each channel's template for this project
}

// Stage is one step of a pipeline run. From/To are byte offsets into the
// deployment's log file, so each stage's output can be shown on its own.
type Stage struct {
	Name     string    `json:"name"`
	Kind     string    `json:"kind"`
	Status   string    `json:"status"` // pending | running | success | failed | skipped | restored
	Started  time.Time `json:"started,omitempty"`
	Finished time.Time `json:"finished,omitempty"`
	From     int64     `json:"from"`
	To       int64     `json:"to"`
	Error    string    `json:"error,omitempty"`
}

type Deployment struct {
	ID         string    `json:"id"`
	ProjectID  string    `json:"projectId"`
	Number     int       `json:"number"`
	By         string    `json:"by,omitempty"`     // who/what triggered it
	Branch     string    `json:"branch,omitempty"` // parameter: branch built
	Ref        string    `json:"ref,omitempty"`    // parameter: exact commit requested
	EnvKeys    []string  `json:"envKeys,omitempty"`
	Mode       string    `json:"mode,omitempty"`
	ServerID   string    `json:"serverId,omitempty"`
	Pipeline   string    `json:"pipeline,omitempty"` // veronica.yml / veronica.json / default
	Stages     []Stage   `json:"stages"`
	Trigger    string    `json:"trigger"` // manual | webhook | rollback
	Commit     string    `json:"commit"`
	Message    string    `json:"message"`
	Author     string    `json:"author,omitempty"` // last commit's author
	Image      string    `json:"image"`
	PrevCommit string    `json:"prevCommit,omitempty"` // compose mode: commit before this deploy
	Status     string    `json:"status"`               // queued | running | success | failed | cancelled
	Error      string    `json:"error,omitempty"`
	CreatedAt  time.Time `json:"createdAt"`
	FinishedAt time.Time `json:"finishedAt,omitempty"`

	enc []byte // JSON as last saved; nil = changed since
}

type Service struct {
	ID        string    `json:"id"`
	Name      string    `json:"name"`
	Template  string    `json:"template"`
	Domain    string    `json:"domain"`
	Port      int       `json:"port"`
	Container string    `json:"container"`
	ServerID  string    `json:"serverId"`
	CreatedAt time.Time `json:"createdAt"`
	CreatedBy string    `json:"createdBy,omitempty"` // user ID
	UpdatedAt time.Time `json:"updatedAt"`
}

// Server is a machine Veronica manages over SSH.
type Server struct {
	ID           string    `json:"id"`
	Name         string    `json:"name"`
	Host         string    `json:"host"`
	Port         int       `json:"port"`
	User         string    `json:"user"`
	HostKeys     []string  `json:"hostKeys"`     // pinned known_hosts lines
	Fingerprints []string  `json:"fingerprints"` // SHA256:… for display
	Network      string    `json:"network"`      // default docker network for services/DB clients
	CreatedAt    time.Time `json:"createdAt"`
	CreatedBy    string    `json:"createdBy,omitempty"` // user ID
	UpdatedAt    time.Time `json:"updatedAt"`
}

type diskProject struct {
	Project
	GitTokenEnc   string `json:"gitTokenEnc,omitempty"`
	WebhookKeyEnc string `json:"webhookKeyEnc,omitempty"`
	EnvEnc        string `json:"envEnc,omitempty"`
}

// Settings are global integrations. Secret fields never leave the server.
type Settings struct {
	S3Endpoint  string `json:"s3Endpoint"` // empty = AWS
	S3Region    string `json:"s3Region"`
	S3Bucket    string `json:"s3Bucket"`
	S3Prefix    string `json:"s3Prefix"`
	S3AccessKey string `json:"s3AccessKey"`
	S3Secret    string `json:"-"`
	// Storage browser bucket, separate from the backup bucket.
	StorageEndpoint  string `json:"storageEndpoint"`
	StorageRegion    string `json:"storageRegion"`
	StorageBucket    string `json:"storageBucket"`
	StorageAccessKey string `json:"storageAccessKey"`
	StorageSecret    string `json:"-"`
	VercelTeamID     string `json:"vercelTeamId"`
	VercelToken      string `json:"-"`
	GitToken         string `json:"-"` // fallback for projects without their own; github.com repos only
	RenderToken      string `json:"-"`
	// Notify holds the notification switches the user changed (kind -> on); see notify.Kinds.
	Notify map[string]bool `json:"notify,omitempty"`
}

// Share is a Veronica-hosted download link to one storage object. A zero
// ExpiresAt never expires; deleting the share revokes it.
type Share struct {
	Token     string    `json:"token"`
	Key       string    `json:"key"`
	Account   string    `json:"account,omitempty"` // storage account id the key lives in
	ExpiresAt time.Time `json:"expiresAt"`
	CreatedAt time.Time `json:"createdAt"`
	CreatedBy string    `json:"createdBy"`
}

// Account is one connected external service: a Vercel or Render account, a
// storage-browser bucket, a backup bucket or a notification channel. There can be several of each kind.
type Account struct {
	ID        string    `json:"id"`
	Kind      string    `json:"kind"` // vercel | render | storage | backup | notify
	Name      string    `json:"name"`
	Endpoint  string    `json:"endpoint,omitempty"` // s3 kinds: empty = AWS
	Region    string    `json:"region,omitempty"`
	Bucket    string    `json:"bucket,omitempty"`
	Prefix    string    `json:"prefix,omitempty"` // backup: folder inside the bucket
	AccessKey string    `json:"accessKey,omitempty"`
	TeamID    string    `json:"teamId,omitempty"`   // vercel
	Type      string    `json:"type,omitempty"`     // notify: webhook | discord | telegram | email
	Target    string    `json:"target,omitempty"`   // notify: telegram chat id / email recipient
	From      string    `json:"from,omitempty"`     // notify email: sender address
	Template  string    `json:"template,omitempty"` // notify: message template, empty = default (see notify.Event)
	Project   string    `json:"project,omitempty"`  // notify: owning project ID; empty = a global channel
	Secret    string    `json:"-"`                  // s3 secret key, or the vercel/render token
	CreatedAt time.Time `json:"createdAt"`
	CreatedBy string    `json:"createdBy,omitempty"` // user ID
	UpdatedAt time.Time `json:"updatedAt"`
}

type diskAccount struct {
	Account
	SecretEnc string `json:"secretEnc,omitempty"`
}

type DBConn struct {
	ID             string    `json:"id"`
	Name           string    `json:"name"`
	Kind           string    `json:"kind"` // postgres | mysql
	Host           string    `json:"host"`
	Port           int       `json:"port"`
	User           string    `json:"user"`
	Database       string    `json:"database"`
	SSLMode        string    `json:"sslMode"` // postgres only
	ReadOnly       bool      `json:"readOnly"`
	ServerID       string    `json:"serverId"`       // "" = local
	Network        string    `json:"network"`        // docker network the DB is on (remote servers)
	BackupSchedule string    `json:"backupSchedule"` // off | daily | weekly
	BackupHour     int       `json:"backupHour"`
	BackupKeep     int       `json:"backupKeep"`
	BackupAccount  string    `json:"backupAccount,omitempty"` // backup bucket account id; "" = the first one
	LastBackupAt   time.Time `json:"lastBackupAt"`
	CreatedAt      time.Time `json:"createdAt"`
	Password       string    `json:"-"`
	CreatedBy      string    `json:"createdBy,omitempty"` // user ID
	UpdatedAt      time.Time `json:"updatedAt"`
}

type Backup struct {
	ID        string    `json:"id"`
	ConnID    string    `json:"connId"`
	Trigger   string    `json:"trigger"`  // manual | schedule
	Location  string    `json:"location"` // s3 | local
	Key       string    `json:"key"`
	Size      int64     `json:"size"`
	Status    string    `json:"status"` // running | success | failed
	Error     string    `json:"error,omitempty"`
	CreatedAt time.Time `json:"createdAt"`
}

type diskSettings struct {
	Settings
	S3SecretEnc      string `json:"s3SecretEnc,omitempty"`
	StorageSecretEnc string `json:"storageSecretEnc,omitempty"`
	VercelTokenEnc   string `json:"vercelTokenEnc,omitempty"`
	GitTokenEnc      string `json:"gitTokenEnc,omitempty"`
	RenderTokenEnc   string `json:"renderTokenEnc,omitempty"`
}

type diskDBConn struct {
	DBConn
	PasswordEnc string `json:"passwordEnc,omitempty"`
}

type diskState struct {
	Projects    []diskProject `json:"projects"`
	Deployments []*Deployment `json:"deployments,omitempty"` // save writes these itself
	Services    []*Service    `json:"services"`
	Settings    diskSettings  `json:"settings"`
	DBConns     []diskDBConn  `json:"databases"`
	Backups     []*Backup     `json:"backups"`
	Servers     []*Server     `json:"servers"`
	Shares      []*Share      `json:"shares,omitempty"`
	Accounts    []diskAccount `json:"accounts,omitempty"`
	Queue       []QueuedJob   `json:"queue,omitempty"`
}

// QueuedJob is a build that waited when Veronica stopped.
type QueuedJob struct {
	DeployID string `json:"deployId"`
	Data     string `json:"data"` // encrypted on disk: a build's parameters can hold secrets
}

type Store struct {
	mu   sync.RWMutex
	path string
	keys *secure.Keys

	projects    map[string]*Project
	deployments []*Deployment
	services    map[string]*Service
	settings    Settings
	dbconns     map[string]*DBConn
	backups     []*Backup
	servers     []*Server
	shares      []*Share
	accounts    []*Account
	queue       []QueuedJob // as on disk
}

var ErrNotFound = errors.New("not found")

func Open(dataDir string, keys *secure.Keys) (*Store, error) {
	s := &Store{
		path:     filepath.Join(dataDir, "state.json"),
		keys:     keys,
		projects: map[string]*Project{},
		services: map[string]*Service{},
		dbconns:  map[string]*DBConn{},
	}
	b, err := os.ReadFile(s.path)
	if errors.Is(err, os.ErrNotExist) {
		return s, nil
	}
	if err != nil {
		return nil, err
	}
	var d diskState
	if err := json.Unmarshal(b, &d); err != nil {
		return nil, err
	}
	for _, dp := range d.Projects {
		p := dp.Project
		if p.GitToken, err = keys.Decrypt(dp.GitTokenEnc); err != nil {
			return nil, err
		}
		if p.WebhookKey, err = keys.Decrypt(dp.WebhookKeyEnc); err != nil {
			return nil, err
		}
		envJSON, err := keys.Decrypt(dp.EnvEnc)
		if err != nil {
			return nil, err
		}
		p.Env = map[string]string{}
		if envJSON != "" {
			_ = json.Unmarshal([]byte(envJSON), &p.Env)
		}
		s.projects[p.ID] = &p
	}
	s.deployments = d.Deployments
	for _, sv := range d.Services {
		s.services[sv.ID] = sv
	}
	s.settings = d.Settings.Settings
	if s.settings.S3Secret, err = keys.Decrypt(d.Settings.S3SecretEnc); err != nil {
		return nil, err
	}
	if s.settings.StorageSecret, err = keys.Decrypt(d.Settings.StorageSecretEnc); err != nil {
		return nil, err
	}
	if s.settings.VercelToken, err = keys.Decrypt(d.Settings.VercelTokenEnc); err != nil {
		return nil, err
	}
	if s.settings.GitToken, err = keys.Decrypt(d.Settings.GitTokenEnc); err != nil {
		return nil, err
	}
	if s.settings.RenderToken, err = keys.Decrypt(d.Settings.RenderTokenEnc); err != nil {
		return nil, err
	}
	for _, dc := range d.DBConns {
		c := dc.DBConn
		if c.Password, err = keys.Decrypt(dc.PasswordEnc); err != nil {
			return nil, err
		}
		s.dbconns[c.ID] = &c
	}
	s.backups = d.Backups
	s.servers = d.Servers
	s.shares = d.Shares
	s.queue = d.Queue
	for _, da := range d.Accounts {
		a := da.Account
		if a.Secret, err = keys.Decrypt(da.SecretEnc); err != nil {
			return nil, err
		}
		s.accounts = append(s.accounts, &a)
	}
	changed := s.migrateAccounts()
	if first, ok := s.ResolveAccount("storage", ""); ok {
		for _, sh := range s.shares {
			if sh.Account == "" {
				sh.Account, changed = first.ID, true
			}
		}
	}
	now := time.Now()
	for _, b := range s.backups {
		if b.Status == "running" {
			b.Status, b.Error = "failed", "interrupted by Veronica restart"
			changed = true
		}
	}
	// Anything left "running" after a restart was interrupted: close it, stage included,
	// so the UI doesn't keep a timer ticking on it. Also repairs records an older
	// version left failed but with a stage still "running". Queued ones stay when their
	// job was saved: the pipeline picks them up again.
	for _, dep := range s.deployments {
		saved := slices.ContainsFunc(s.queue, func(q QueuedJob) bool { return q.DeployID == dep.ID })
		if dep.Status == "running" || dep.Status == "queued" && !saved {
			dep.Status, dep.Error = "failed", "interrupted by Veronica restart"
			changed = true
		}
		if dep.Status != "failed" && dep.Status != "success" {
			continue
		}
		if dep.FinishedAt.IsZero() {
			dep.FinishedAt, changed = now, true
		}
		for i := range dep.Stages {
			if dep.Stages[i].Status == "running" {
				dep.Stages[i].Status, dep.Stages[i].Finished, changed = "failed", now, true
			}
		}
	}
	if changed {
		if err := s.save(); err != nil {
			return nil, err
		}
	}
	return s, nil
}

// save must be called with the write lock held.
func (s *Store) save() error {
	var d diskState
	for _, p := range s.projects {
		dp := diskProject{Project: *p}
		var err error
		if dp.GitTokenEnc, err = s.keys.Encrypt(p.GitToken); err != nil {
			return err
		}
		if dp.WebhookKeyEnc, err = s.keys.Encrypt(p.WebhookKey); err != nil {
			return err
		}
		envJSON, _ := json.Marshal(p.Env)
		if dp.EnvEnc, err = s.keys.Encrypt(string(envJSON)); err != nil {
			return err
		}
		d.Projects = append(d.Projects, dp)
	}
	for _, sv := range s.services {
		d.Services = append(d.Services, sv)
	}
	d.Settings.Settings = s.settings
	var err error
	if d.Settings.S3SecretEnc, err = s.keys.Encrypt(s.settings.S3Secret); err != nil {
		return err
	}
	if d.Settings.StorageSecretEnc, err = s.keys.Encrypt(s.settings.StorageSecret); err != nil {
		return err
	}
	if d.Settings.VercelTokenEnc, err = s.keys.Encrypt(s.settings.VercelToken); err != nil {
		return err
	}
	if d.Settings.GitTokenEnc, err = s.keys.Encrypt(s.settings.GitToken); err != nil {
		return err
	}
	if d.Settings.RenderTokenEnc, err = s.keys.Encrypt(s.settings.RenderToken); err != nil {
		return err
	}
	for _, c := range s.dbconns {
		dc := diskDBConn{DBConn: *c}
		if dc.PasswordEnc, err = s.keys.Encrypt(c.Password); err != nil {
			return err
		}
		d.DBConns = append(d.DBConns, dc)
	}
	d.Backups = s.backups
	d.Servers = s.servers
	d.Shares = s.shares
	d.Queue = s.queue
	for _, a := range s.accounts {
		da := diskAccount{Account: *a}
		if da.SecretEnc, err = s.keys.Encrypt(a.Secret); err != nil {
			return err
		}
		d.Accounts = append(d.Accounts, da)
	}
	rest, err := json.Marshal(d)
	if err != nil {
		return err
	}
	// Deployment history is most of the file and all but one entry is unchanged, so it is
	// joined from each entry's cached JSON, in front of the other fields.
	var b bytes.Buffer
	b.WriteString(`{"deployments":[`)
	for i, dep := range s.deployments {
		if dep.enc == nil {
			if dep.enc, err = json.Marshal(dep); err != nil {
				return err
			}
		}
		if i > 0 {
			b.WriteByte(',')
		}
		b.Write(dep.enc)
	}
	b.WriteString("],")
	b.Write(rest[1:])
	tmp := s.path + ".tmp"
	if err := os.WriteFile(tmp, b.Bytes(), 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, s.path)
}

// stampNew fills in who made a row and when, whatever the caller put there.
func stampNew(by string, createdBy *string, created, updated *time.Time) {
	now := time.Now().UTC()
	*createdBy, *created, *updated = by, now, now
}

// AdoptRows gives rows from before teams, which don't say who made them, to the owner:
// nobody else could sign in then.
func (s *Store) AdoptRows(ownerID string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	changed := false
	fill := func(by *string, created time.Time, updated *time.Time) {
		if *by == "" {
			*by, changed = ownerID, true
		}
		if updated.IsZero() {
			*updated, changed = created, true
		}
	}
	for _, p := range s.projects {
		fill(&p.CreatedBy, p.CreatedAt, &p.UpdatedAt)
	}
	for _, x := range s.services {
		fill(&x.CreatedBy, x.CreatedAt, &x.UpdatedAt)
	}
	for _, x := range s.servers {
		fill(&x.CreatedBy, x.CreatedAt, &x.UpdatedAt)
	}
	for _, x := range s.dbconns {
		fill(&x.CreatedBy, x.CreatedAt, &x.UpdatedAt)
	}
	for _, x := range s.accounts {
		fill(&x.CreatedBy, x.CreatedAt, &x.UpdatedAt)
	}
	if !changed {
		return nil
	}
	return s.save()
}

// ---- projects ----

func (s *Store) Projects() []Project {
	s.mu.RLock()
	defer s.mu.RUnlock()
	out := make([]Project, 0, len(s.projects))
	for _, p := range s.projects {
		out = append(out, copyProject(p))
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Name < out[j].Name })
	return out
}

func (s *Store) Project(id string) (Project, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	p, ok := s.projects[id]
	if !ok {
		return Project{}, ErrNotFound
	}
	return copyProject(p), nil
}

func (s *Store) ProjectByName(name string) (Project, bool) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	for _, p := range s.projects {
		if p.Name == name {
			return copyProject(p), true
		}
	}
	return Project{}, false
}

// AddProject stores a new project created by a person (user ID).
func (s *Store) AddProject(p Project, by string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	cp := copyProject(&p)
	stampNew(by, &cp.CreatedBy, &cp.CreatedAt, &cp.UpdatedAt)
	s.projects[p.ID] = &cp
	return s.save()
}

// UpdateProject applies fn to the stored project atomically. UpdatedAt moves when
// settings change, not when a deploy only moves the build number or live container.
func (s *Store) UpdateProject(id string, fn func(*Project)) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	p, ok := s.projects[id]
	if !ok {
		return ErrNotFound
	}
	old := copyProject(p)
	fn(p)
	old.Builds, old.Current, old.CurrentImg = p.Builds, p.Current, p.CurrentImg
	if !reflect.DeepEqual(old, copyProject(p)) {
		p.UpdatedAt = time.Now().UTC()
	}
	return s.save()
}

func (s *Store) DeleteProject(id string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	delete(s.projects, id)
	accts := s.accounts[:0] // the project's own notification channels go with it
	for _, a := range s.accounts {
		if a.Project != id {
			accts = append(accts, a)
		}
	}
	s.accounts = accts
	kept := s.deployments[:0]
	for _, d := range s.deployments {
		if d.ProjectID != id {
			kept = append(kept, d)
		}
	}
	s.deployments = kept
	return s.save()
}

func copyProject(p *Project) Project {
	cp := *p
	cp.Env = map[string]string{}
	for k, v := range p.Env {
		cp.Env[k] = v
	}
	return cp
}

// ---- deployments ----

const maxDeploymentsPerProject = 50

func (s *Store) AddDeployment(d *Deployment) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	cp := copyDeployment(d) // the caller keeps using d
	s.deployments = append(s.deployments, &cp)
	// trim history per project
	count := map[string]int{}
	kept := make([]*Deployment, 0, len(s.deployments))
	for i := len(s.deployments) - 1; i >= 0; i-- {
		dep := s.deployments[i]
		count[dep.ProjectID]++
		if count[dep.ProjectID] <= maxDeploymentsPerProject {
			kept = append(kept, dep)
		}
	}
	for i, j := 0, len(kept)-1; i < j; i, j = i+1, j-1 {
		kept[i], kept[j] = kept[j], kept[i]
	}
	s.deployments = kept
	return s.save()
}

// copyDeployment gives the copy its own stages: the pipeline edits the ones it reads
// while other goroutines save or read the same deployment.
func copyDeployment(d *Deployment) Deployment {
	cp := *d
	cp.Stages, cp.enc = slices.Clone(d.Stages), nil
	return cp
}

func (s *Store) UpdateDeployment(id string, fn func(*Deployment)) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, d := range s.deployments {
		if d.ID == id {
			fn(d)
			d.enc = nil
			return s.save()
		}
	}
	return ErrNotFound
}

// SaveQueue replaces the saved build queue.
func (s *Store) SaveQueue(jobs []QueuedJob) error {
	enc := make([]QueuedJob, len(jobs))
	for i, j := range jobs {
		data, err := s.keys.Encrypt(j.Data)
		if err != nil {
			return err
		}
		enc[i] = QueuedJob{j.DeployID, data}
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	s.queue = enc
	return s.save()
}

// TakeQueue returns the saved build queue and clears it. The jobs count even with an
// error: one that can't be decrypted has no Data.
func (s *Store) TakeQueue() ([]QueuedJob, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if len(s.queue) == 0 {
		return nil, nil
	}
	var errs error
	jobs := make([]QueuedJob, len(s.queue))
	for i, j := range s.queue {
		data, err := s.keys.Decrypt(j.Data)
		errs = errors.Join(errs, err)
		jobs[i] = QueuedJob{j.DeployID, data}
	}
	s.queue = nil
	return jobs, errors.Join(errs, s.save())
}

func (s *Store) Deployment(id string) (Deployment, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	for _, d := range s.deployments {
		if d.ID == id {
			return copyDeployment(d), nil
		}
	}
	return Deployment{}, ErrNotFound
}

// Deployments returns newest first; projectID "" means all.
func (s *Store) Deployments(projectID string, limit int) []Deployment {
	s.mu.RLock()
	defer s.mu.RUnlock()
	out := make([]Deployment, 0, max(limit, 0)) // never nil: the UI reads .length / .some on the JSON array
	for i := len(s.deployments) - 1; i >= 0; i-- {
		d := s.deployments[i]
		if projectID == "" || d.ProjectID == projectID {
			out = append(out, copyDeployment(d))
			if limit > 0 && len(out) >= limit {
				break
			}
		}
	}
	return out
}

// ---- services ----

func (s *Store) Services() []Service {
	s.mu.RLock()
	defer s.mu.RUnlock()
	out := make([]Service, 0, len(s.services))
	for _, sv := range s.services {
		out = append(out, *sv)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Name < out[j].Name })
	return out
}

func (s *Store) Service(id string) (Service, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	sv, ok := s.services[id]
	if !ok {
		return Service{}, ErrNotFound
	}
	return *sv, nil
}

// PutService adds a service (created by user ID by) or replaces one.
func (s *Store) PutService(sv Service, by string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	stampNew(by, &sv.CreatedBy, &sv.CreatedAt, &sv.UpdatedAt)
	if old, ok := s.services[sv.ID]; ok {
		sv.CreatedBy, sv.CreatedAt = old.CreatedBy, old.CreatedAt
	}
	s.services[sv.ID] = &sv
	return s.save()
}

func (s *Store) DeleteService(id string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	delete(s.services, id)
	return s.save()
}

// NameTaken reports whether a project or service already uses name.
func (s *Store) NameTaken(name string) bool {
	s.mu.RLock()
	defer s.mu.RUnlock()
	for _, p := range s.projects {
		if p.Name == name {
			return true
		}
	}
	for _, sv := range s.services {
		if sv.Name == name {
			return true
		}
	}
	return false
}

// ---- settings ----

func (s *Store) Settings() Settings {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.settings
}

func (s *Store) UpdateSettings(fn func(*Settings)) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	fn(&s.settings)
	return s.save()
}

// ---- accounts ----

// migrateAccounts turns the old single-instance settings (one backup bucket,
// one storage bucket, one Vercel token, one Render token) into accounts, once.
func (s *Store) migrateAccounts() bool {
	st := &s.settings
	now := time.Now().UTC()
	add := func(a Account) {
		a.ID, a.CreatedAt = secure.RandomToken(4), now
		s.accounts = append(s.accounts, &a)
	}
	has := func(kind string) bool {
		for _, a := range s.accounts {
			if a.Kind == kind {
				return true
			}
		}
		return false
	}
	changed := false
	if (st.S3Bucket != "" || st.S3Secret != "") && !has("backup") {
		add(Account{Kind: "backup", Name: orDefault(st.S3Bucket, "Backups"), Endpoint: st.S3Endpoint, Region: st.S3Region,
			Bucket: st.S3Bucket, Prefix: st.S3Prefix, AccessKey: st.S3AccessKey, Secret: st.S3Secret})
		changed = true
	}
	if (st.StorageBucket != "" || st.StorageSecret != "") && !has("storage") {
		add(Account{Kind: "storage", Name: orDefault(st.StorageBucket, "Storage"), Endpoint: st.StorageEndpoint, Region: st.StorageRegion,
			Bucket: st.StorageBucket, AccessKey: st.StorageAccessKey, Secret: st.StorageSecret})
		changed = true
	}
	if st.VercelToken != "" && !has("vercel") {
		add(Account{Kind: "vercel", Name: "Vercel", TeamID: st.VercelTeamID, Secret: st.VercelToken})
		changed = true
	}
	if st.RenderToken != "" && !has("render") {
		add(Account{Kind: "render", Name: "Render", Secret: st.RenderToken})
		changed = true
	}
	if changed { // the old fields are dead from here on
		st.S3Endpoint, st.S3Region, st.S3Bucket, st.S3Prefix, st.S3AccessKey, st.S3Secret = "", "", "", "", "", ""
		st.StorageEndpoint, st.StorageRegion, st.StorageBucket, st.StorageAccessKey, st.StorageSecret = "", "", "", "", ""
		st.VercelTeamID, st.VercelToken, st.RenderToken = "", "", ""
	}
	return changed
}

func orDefault(v, d string) string {
	if v == "" {
		return d
	}
	return v
}

// Accounts lists the accounts of one kind ("" = all), oldest first.
func (s *Store) Accounts(kind string) []Account {
	s.mu.RLock()
	defer s.mu.RUnlock()
	out := []Account{}
	for _, a := range s.accounts {
		if kind == "" || a.Kind == kind {
			out = append(out, *a)
		}
	}
	sort.Slice(out, func(i, j int) bool {
		if !out[i].CreatedAt.Equal(out[j].CreatedAt) {
			return out[i].CreatedAt.Before(out[j].CreatedAt)
		}
		return out[i].ID < out[j].ID
	})
	return out
}

// ResolveAccount finds an account of kind by id or name (case-insensitive).
// An empty ref picks the oldest account of that kind.
func (s *Store) ResolveAccount(kind, ref string) (Account, bool) {
	all := s.Accounts(kind)
	if ref == "" {
		if len(all) > 0 {
			return all[0], true
		}
		return Account{}, false
	}
	for _, a := range all {
		if a.ID == ref || strings.EqualFold(a.Name, ref) {
			return a, true
		}
	}
	return Account{}, false
}

func (s *Store) AddAccount(a Account, by string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	stampNew(by, &a.CreatedBy, &a.CreatedAt, &a.UpdatedAt)
	s.accounts = append(s.accounts, &a)
	return s.save()
}

func (s *Store) UpdateAccount(id string, fn func(*Account)) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, a := range s.accounts {
		if a.ID == id {
			by, at := a.CreatedBy, a.CreatedAt
			fn(a)
			a.CreatedBy, a.CreatedAt, a.UpdatedAt = by, at, time.Now().UTC()
			return s.save()
		}
	}
	return ErrNotFound
}

// ErrInUse means an account can't be removed because something still points at it.
var ErrInUse = errors.New("account in use")

// DeleteAccount removes an account. It never touches anything else: if share
// links or databases still depend on it, it refuses and says what.
func (s *Store) DeleteAccount(id string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	idx := -1
	var acct *Account
	var oldest *Account // the default of this kind: what "no choice made" resolves to
	for i, a := range s.accounts {
		if a.ID == id {
			idx, acct = i, a
		}
	}
	if acct == nil {
		return ErrNotFound
	}
	for _, a := range s.accounts {
		if a.Kind == acct.Kind && (oldest == nil || a.CreatedAt.Before(oldest.CreatedAt) || (a.CreatedAt.Equal(oldest.CreatedAt) && a.ID < oldest.ID)) {
			oldest = a
		}
	}
	switch acct.Kind {
	case "storage":
		n := 0
		for _, sh := range s.shares {
			if sh.Account == id {
				n++
			}
		}
		if n > 0 {
			return fmt.Errorf("%w: %d share link(s) point into this bucket. Revoke them first (Storage → Links)", ErrInUse, n)
		}
	case "backup":
		var names []string
		for _, c := range s.dbconns {
			if c.BackupAccount == id || (c.BackupAccount == "" && oldest.ID == id) {
				names = append(names, c.Name)
			}
		}
		if len(names) > 0 {
			sort.Strings(names)
			return fmt.Errorf("%w: databases back up to it (%s). Give them another backup bucket first", ErrInUse, strings.Join(names, ", "))
		}
	}
	s.accounts = append(s.accounts[:idx], s.accounts[idx+1:]...)
	return s.save()
}

// ---- storage shares ----

func (s *Store) Shares() []Share {
	s.mu.RLock()
	defer s.mu.RUnlock()
	out := make([]Share, 0, len(s.shares))
	for _, sh := range s.shares {
		out = append(out, *sh)
	}
	return out
}

func (s *Store) Share(token string) (Share, bool) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	for _, sh := range s.shares {
		if sh.Token == token {
			return *sh, true
		}
	}
	return Share{}, false
}

func (s *Store) AddShare(sh Share) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.shares = append(s.shares, &sh)
	return s.save()
}

func (s *Store) DeleteShare(token string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	kept := s.shares[:0]
	for _, sh := range s.shares {
		if sh.Token != token {
			kept = append(kept, sh)
		}
	}
	s.shares = kept
	return s.save()
}

// ---- database connections ----

func (s *Store) DBConns() []DBConn {
	s.mu.RLock()
	defer s.mu.RUnlock()
	out := make([]DBConn, 0, len(s.dbconns))
	for _, c := range s.dbconns {
		out = append(out, *c)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Name < out[j].Name })
	return out
}

func (s *Store) DBConn(id string) (DBConn, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	c, ok := s.dbconns[id]
	if !ok {
		return DBConn{}, ErrNotFound
	}
	return *c, nil
}

func (s *Store) AddDBConn(c DBConn, by string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	stampNew(by, &c.CreatedBy, &c.CreatedAt, &c.UpdatedAt)
	s.dbconns[c.ID] = &c
	return s.save()
}

func (s *Store) UpdateDBConn(id string, fn func(*DBConn)) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	c, ok := s.dbconns[id]
	if !ok {
		return ErrNotFound
	}
	old := *c
	fn(c)
	old.LastBackupAt = c.LastBackupAt // a finished backup isn't a change to the connection
	if old != *c {
		c.UpdatedAt = time.Now().UTC()
	}
	return s.save()
}

func (s *Store) DeleteDBConn(id string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	delete(s.dbconns, id)
	return s.save()
}

func (s *Store) DBConnNameTaken(name, exceptID string) bool {
	s.mu.RLock()
	defer s.mu.RUnlock()
	for _, c := range s.dbconns {
		if c.Name == name && c.ID != exceptID {
			return true
		}
	}
	return false
}

// ---- backups ----

const maxBackupRecords = 500

func (s *Store) AddBackup(b *Backup) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	cp := *b // the caller keeps using b
	s.backups = append(s.backups, &cp)
	if len(s.backups) > maxBackupRecords {
		s.backups = s.backups[len(s.backups)-maxBackupRecords:]
	}
	return s.save()
}

func (s *Store) UpdateBackup(id string, fn func(*Backup)) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, b := range s.backups {
		if b.ID == id {
			fn(b)
			return s.save()
		}
	}
	return ErrNotFound
}

func (s *Store) Backup(id string) (Backup, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	for _, b := range s.backups {
		if b.ID == id {
			return *b, nil
		}
	}
	return Backup{}, ErrNotFound
}

// Backups returns newest first for a connection ("" = all).
func (s *Store) Backups(connID string, limit int) []Backup {
	s.mu.RLock()
	defer s.mu.RUnlock()
	out := []Backup{}
	for i := len(s.backups) - 1; i >= 0; i-- {
		b := s.backups[i]
		if connID == "" || b.ConnID == connID {
			out = append(out, *b)
			if limit > 0 && len(out) >= limit {
				break
			}
		}
	}
	return out
}

// MarkBackupsDeleted flags records whose objects were removed by retention.
func (s *Store) MarkBackupsDeleted(keys map[string]bool) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, b := range s.backups {
		if keys[b.Key] && b.Status == "success" {
			b.Status = "pruned"
		}
	}
	return s.save()
}

// ---- servers ----

func (s *Store) Servers() []Server {
	s.mu.RLock()
	defer s.mu.RUnlock()
	out := make([]Server, 0, len(s.servers))
	for _, sv := range s.servers {
		out = append(out, *sv)
	}
	return out
}

func (s *Store) Server(id string) (Server, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	for _, sv := range s.servers {
		if sv.ID == id {
			return *sv, nil
		}
	}
	return Server{}, ErrNotFound
}

// PutServer adds a server (created by user ID by) or replaces one.
func (s *Store) PutServer(sv Server, by string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	stampNew(by, &sv.CreatedBy, &sv.CreatedAt, &sv.UpdatedAt)
	for i, x := range s.servers {
		if x.ID == sv.ID {
			sv.CreatedBy, sv.CreatedAt = x.CreatedBy, x.CreatedAt
			s.servers[i] = &sv
			return s.save()
		}
	}
	s.servers = append(s.servers, &sv)
	return s.save()
}

func (s *Store) DeleteServer(id string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	kept := s.servers[:0]
	for _, x := range s.servers {
		if x.ID != id {
			kept = append(kept, x)
		}
	}
	s.servers = kept
	return s.save()
}

// ServerInUse reports what still references a server.
func (s *Store) ServerInUse(id string) []string {
	s.mu.RLock()
	defer s.mu.RUnlock()
	var uses []string
	for _, p := range s.projects {
		if p.ServerID == id {
			uses = append(uses, "project "+p.Name)
		}
	}
	for _, sv := range s.services {
		if sv.ServerID == id {
			uses = append(uses, "service "+sv.Name)
		}
	}
	for _, c := range s.dbconns {
		if c.ServerID == id {
			uses = append(uses, "database "+c.Name)
		}
	}
	return uses
}

// NextBuildNumber increments and returns a project's build counter.
func (s *Store) NextBuildNumber(projectID string) (int, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	p, ok := s.projects[projectID]
	if !ok {
		return 0, ErrNotFound
	}
	if p.Builds == 0 {
		// first build under numbering: continue after existing history
		for _, d := range s.deployments {
			if d.ProjectID == projectID && d.Number > p.Builds {
				p.Builds = d.Number
			}
		}
	}
	p.Builds++
	return p.Builds, s.save()
}
