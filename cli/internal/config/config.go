// Package config reads and validates the configuration file of zuke.
package config

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"time"

	"github.com/dbcls/backup-system/cli/internal/durationx"
	"github.com/dbcls/backup-system/cli/internal/exclude"
)

const (
	// EnvVar is the environment variable that holds the path of the
	// configuration file.
	EnvVar = "ZUKE_CONFIG"
	// DefaultFileName is the name of the configuration file that zuke reads
	// from the current directory.
	DefaultFileName = "zuke.json"

	defaultCommandTimeout = time.Hour
	defaultMaxRemoved     = 50
)

// The types of a destination.
const (
	TypeS3     = "s3"
	TypeRemote = "remote"
	TypeLocal  = "local"
)

// Config is a validated configuration file.
type Config struct {
	Service Service
	// Server.URL is empty when zuke does not send results.
	Server   Server
	Before   []Command
	Policies []Policy
	// ServerCopy is the configuration file as zuke sends it to the Zuke
	// server: without the token, and with null for the value of each
	// environment variable of a command.
	ServerCopy json.RawMessage
}

// Service identifies the service that owns the data.
type Service struct {
	ID    string
	Label string
}

// Server is the address and the token of the Zuke server.
type Server struct {
	URL   string
	Token string
}

// Command is a command that zuke runs before a copy.
type Command struct {
	Command []string
	Cwd     string
	Env     map[string]string
	Timeout time.Duration
}

// Policy tells which directories zuke copies, how often, and to which
// destination.
type Policy struct {
	Name          string
	Every         time.Duration
	KeepSnapshots int
	Sources       []Source
	Before        []Command
	Destination   Destination
	// MaxRemoved is a percentage from 0 to 100.
	MaxRemoved int
	LockFile   string
}

// Source is one directory that zuke copies.
type Source struct {
	Name string
	Path string
	// Exclude has the patterns as the configuration file has them.
	Exclude []string
	// Matcher is the compiled form of Exclude.
	Matcher *exclude.Matcher
}

// Destination is the place where zuke stores the copy.
// The fields after Type have a value only for the types that use them.
type Destination struct {
	Name string
	Type string

	Endpoint        string
	Bucket          string
	Prefix          string
	Region          string
	StorageClass    string
	CredentialsFile string

	Host string

	Path string
}

// Policy returns the policy that has the name.
func (c *Config) Policy(name string) (*Policy, bool) {
	for i := range c.Policies {
		if c.Policies[i].Name == name {
			return &c.Policies[i], true
		}
	}

	return nil, false
}

// Find returns the path of the configuration file.
//
// Find uses the first of these that has a value: flagPath, the environment
// variable ZUKE_CONFIG, and zuke.json in the current directory.
// Find does not try a later candidate when an earlier candidate has a value
// but the file does not exist.
func Find(flagPath string, getenv func(string) string) (string, error) {
	if flagPath != "" {
		return flagPath, nil
	}
	if p := getenv(EnvVar); p != "" {
		return p, nil
	}
	if _, err := os.Stat(DefaultFileName); err == nil {
		return DefaultFileName, nil
	}

	return "", fmt.Errorf(
		"no configuration file: use --config, set %s, or put %s in the current directory",
		EnvVar, DefaultFileName,
	)
}

// Load reads and validates the configuration file at path.
func Load(path string) (*Config, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, fmt.Errorf("read the configuration file: %w", err)
	}
	abs, err := filepath.Abs(path)
	if err != nil {
		return nil, fmt.Errorf("read the configuration file: %w", err)
	}
	cfg, err := Parse(data, filepath.Dir(abs))
	if err != nil {
		return nil, fmt.Errorf("%s: %w", path, err)
	}

	return cfg, nil
}

// The raw types have the fields of the configuration file. Parse decodes
// the file into them, and serverCopy encodes them again, so a field that the
// file does not have is not in the copy.
type rawConfig struct {
	Service  *rawService  `json:"service,omitempty"`
	Server   *rawServer   `json:"server,omitempty"`
	Before   []rawCommand `json:"before,omitempty"`
	Policies []rawPolicy  `json:"policies,omitempty"`
}

type rawService struct {
	ID    string `json:"id,omitempty"`
	Label string `json:"label,omitempty"`
}

type rawServer struct {
	URL   string `json:"url,omitempty"`
	Token string `json:"token,omitempty"`
}

type rawCommand struct {
	Command []string `json:"command,omitempty"`
	Cwd     string   `json:"cwd,omitempty"`
	Env     rawEnv   `json:"env,omitempty"`
	Timeout string   `json:"timeout,omitempty"`
}

// rawEnv has the environment variables of a command. The values can be
// secrets, so the encoded form has the names only.
type rawEnv map[string]string

// MarshalJSON writes null for each value.
func (e rawEnv) MarshalJSON() ([]byte, error) {
	names := make(map[string]any, len(e))
	for name := range e {
		names[name] = nil
	}

	return json.Marshal(names)
}

type rawPolicy struct {
	Name          string          `json:"name,omitempty"`
	Every         string          `json:"every,omitempty"`
	KeepSnapshots int             `json:"keep_snapshots,omitempty"`
	Sources       []rawSource     `json:"sources,omitempty"`
	Before        []rawCommand    `json:"before,omitempty"`
	Destination   *rawDestination `json:"destination,omitempty"`
	MaxRemoved    string          `json:"max_removed,omitempty"`
	LockFile      string          `json:"lock_file,omitempty"`
}

type rawSource struct {
	Name    string   `json:"name,omitempty"`
	Path    string   `json:"path,omitempty"`
	Exclude []string `json:"exclude,omitempty"`
}

type rawDestination struct {
	Name            string `json:"name,omitempty"`
	Type            string `json:"type,omitempty"`
	Endpoint        string `json:"endpoint,omitempty"`
	Bucket          string `json:"bucket,omitempty"`
	Prefix          string `json:"prefix,omitempty"`
	Region          string `json:"region,omitempty"`
	StorageClass    string `json:"storage_class,omitempty"`
	CredentialsFile string `json:"credentials_file,omitempty"`
	Host            string `json:"host,omitempty"`
	Path            string `json:"path,omitempty"`
}

// serverCopy returns the configuration file without its secrets.
func serverCopy(raw *rawConfig) (json.RawMessage, error) {
	public := *raw
	if raw.Server != nil {
		public.Server = &rawServer{URL: raw.Server.URL}
	}
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	// A path can have a character that the HTML escape changes.
	enc.SetEscapeHTML(false)
	if err := enc.Encode(&public); err != nil {
		return nil, fmt.Errorf("encode the copy for the Zuke server: %w", err)
	}

	return bytes.TrimSpace(buf.Bytes()), nil
}

// Parse validates the content of a configuration file.
//
// dir is the directory of the configuration file.
// Parse uses dir for the default lock file of each policy.
func Parse(data []byte, dir string) (*Config, error) {
	dec := json.NewDecoder(bytes.NewReader(data))
	// A field name with a mistake must stop zuke when it starts.
	dec.DisallowUnknownFields()
	var raw rawConfig
	if err := dec.Decode(&raw); err != nil {
		return nil, fmt.Errorf("parse JSON: %w", err)
	}
	if _, err := dec.Token(); !errors.Is(err, io.EOF) {
		return nil, errors.New("parse JSON: the file has data after the first JSON value")
	}

	cfg := &Config{}
	if raw.Service == nil {
		return nil, errors.New("service: required")
	}
	if raw.Service.ID == "" {
		return nil, errors.New("service.id: required")
	}
	if raw.Service.Label == "" {
		return nil, errors.New("service.label: required")
	}
	cfg.Service = Service{ID: raw.Service.ID, Label: raw.Service.Label}

	if raw.Server != nil {
		if err := checkServer(raw.Server); err != nil {
			return nil, err
		}
		cfg.Server = Server{URL: raw.Server.URL, Token: raw.Server.Token}
	}

	before, err := convertCommands("before", raw.Before)
	if err != nil {
		return nil, err
	}
	cfg.Before = before

	seen := map[string]int{}
	for i := range raw.Policies {
		field := fmt.Sprintf("policies[%d]", i)
		p, err := convertPolicy(field, &raw.Policies[i], dir)
		if err != nil {
			return nil, err
		}
		if prev, dup := seen[p.Name]; dup {
			return nil, fmt.Errorf("%s.name: %q is also the name of policies[%d]", field, p.Name, prev)
		}
		seen[p.Name] = i
		cfg.Policies = append(cfg.Policies, *p)
	}
	if cfg.ServerCopy, err = serverCopy(&raw); err != nil {
		return nil, err
	}

	return cfg, nil
}

func checkServer(s *rawServer) error {
	if s.URL == "" {
		return nil
	}
	if err := CheckServerURL(s.URL); err != nil {
		return fmt.Errorf("server.url: %w", err)
	}
	if s.Token == "" {
		return errors.New("server.token: required when server.url has a value")
	}

	return nil
}

// CheckServerURL returns an error when raw is not an address that zuke can
// use for the Zuke server.
func CheckServerURL(raw string) error {
	return checkHTTPURL(raw)
}

func checkHTTPURL(raw string) error {
	u, err := url.Parse(raw)
	if err != nil {
		return fmt.Errorf("%q is not a URL", raw)
	}
	if (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
		return fmt.Errorf("%q must be a URL that starts with http:// or https://", raw)
	}

	return nil
}

func convertCommands(field string, raws []rawCommand) ([]Command, error) {
	cmds := make([]Command, 0, len(raws))
	for i, raw := range raws {
		f := fmt.Sprintf("%s[%d]", field, i)
		if len(raw.Command) == 0 || raw.Command[0] == "" {
			return nil, fmt.Errorf("%s.command: required, and the first element must be the program", f)
		}
		if raw.Cwd != "" && !filepath.IsAbs(raw.Cwd) {
			return nil, fmt.Errorf("%s.cwd: %q must be an absolute path", f, raw.Cwd)
		}
		timeout := defaultCommandTimeout
		if raw.Timeout != "" {
			d, err := parsePositiveDuration(raw.Timeout)
			if err != nil {
				return nil, fmt.Errorf("%s.timeout: %w", f, err)
			}
			timeout = d
		}
		cmds = append(cmds, Command{Command: raw.Command, Cwd: raw.Cwd, Env: raw.Env, Timeout: timeout})
	}

	return cmds, nil
}

func parsePositiveDuration(s string) (time.Duration, error) {
	d, err := durationx.Parse(s)
	if err != nil {
		return 0, err
	}
	if d <= 0 {
		return 0, fmt.Errorf("%q must be longer than zero", s)
	}

	return d, nil
}

// A name becomes the name of a directory at the destination.
// The name can have only the characters that every destination stores without
// a change.
var namePattern = regexp.MustCompile(`^[A-Za-z0-9._-]+$`)

func checkName(name string) error {
	if name == "" {
		return errors.New("required")
	}
	if !namePattern.MatchString(name) || name == "." || name == ".." {
		return fmt.Errorf(`%q must have only letters, digits, ".", "_", and "-", and cannot be "." or ".."`, name)
	}

	return nil
}

func convertPolicy(field string, raw *rawPolicy, dir string) (*Policy, error) {
	if err := checkName(raw.Name); err != nil {
		return nil, fmt.Errorf("%s.name: %w", field, err)
	}
	if raw.Every == "" {
		return nil, fmt.Errorf("%s.every: required", field)
	}
	every, err := parsePositiveDuration(raw.Every)
	if err != nil {
		return nil, fmt.Errorf("%s.every: %w", field, err)
	}
	if raw.KeepSnapshots < 1 {
		return nil, fmt.Errorf("%s.keep_snapshots: required, and must be 1 or more", field)
	}
	sources, err := convertSources(field+".sources", raw.Sources)
	if err != nil {
		return nil, err
	}
	before, err := convertCommands(field+".before", raw.Before)
	if err != nil {
		return nil, err
	}
	if raw.Destination == nil {
		return nil, fmt.Errorf("%s.destination: required", field)
	}
	dest, err := convertDestination(field+".destination", raw.Destination, dir)
	if err != nil {
		return nil, err
	}
	maxRemoved := defaultMaxRemoved
	if raw.MaxRemoved != "" {
		maxRemoved, err = parsePercent(raw.MaxRemoved)
		if err != nil {
			return nil, fmt.Errorf("%s.max_removed: %w", field, err)
		}
	}
	lockFile := raw.LockFile
	switch {
	case lockFile == "":
		lockFile = filepath.Join(dir, raw.Name+".lock")
	case !filepath.IsAbs(lockFile):
		return nil, fmt.Errorf("%s.lock_file: %q must be an absolute path", field, lockFile)
	}

	return &Policy{
		Name:          raw.Name,
		Every:         every,
		KeepSnapshots: raw.KeepSnapshots,
		Sources:       sources,
		Before:        before,
		Destination:   *dest,
		MaxRemoved:    maxRemoved,
		LockFile:      lockFile,
	}, nil
}

func convertSources(field string, raws []rawSource) ([]Source, error) {
	if len(raws) == 0 {
		return nil, fmt.Errorf("%s: required, and must have 1 or more elements", field)
	}
	sources := make([]Source, 0, len(raws))
	seen := map[string]int{}
	for i, raw := range raws {
		f := fmt.Sprintf("%s[%d]", field, i)
		if err := checkName(raw.Name); err != nil {
			return nil, fmt.Errorf("%s.name: %w", f, err)
		}
		if prev, dup := seen[raw.Name]; dup {
			return nil, fmt.Errorf("%s.name: %q is also the name of %s[%d]", f, raw.Name, field, prev)
		}
		seen[raw.Name] = i
		if err := checkAbsolutePath(raw.Path); err != nil {
			return nil, fmt.Errorf("%s.path: %w", f, err)
		}
		matcher, err := exclude.NewMatcher(raw.Exclude)
		if err != nil {
			return nil, fmt.Errorf("%s.exclude%w", f, err)
		}
		sources = append(sources, Source{Name: raw.Name, Path: raw.Path, Exclude: raw.Exclude, Matcher: matcher})
	}

	return sources, nil
}

func checkAbsolutePath(p string) error {
	if p == "" {
		return errors.New("required")
	}
	if !filepath.IsAbs(p) {
		return fmt.Errorf("%q must be an absolute path", p)
	}

	return nil
}

var percentPattern = regexp.MustCompile(`^[0-9]{1,3}%$`)

func parsePercent(s string) (int, error) {
	if !percentPattern.MatchString(s) {
		return 0, fmt.Errorf(`%q must be a whole number from 0 to 100 and "%%", such as "50%%"`, s)
	}
	n, err := strconv.Atoi(s[:len(s)-1])
	if err != nil || n > 100 {
		return 0, fmt.Errorf(`%q must be a whole number from 0 to 100 and "%%", such as "50%%"`, s)
	}

	return n, nil
}

// convertDestination checks a destination. dir is the directory of the
// configuration file: the credentials file of an S3 destination is there
// when the configuration does not name another file.
func convertDestination(field string, raw *rawDestination, dir string) (*Destination, error) {
	// The name becomes the name of the credentials file.
	if err := checkName(raw.Name); err != nil {
		return nil, fmt.Errorf("%s.name: %w", field, err)
	}
	type fieldValue struct {
		name  string
		value string
	}
	var required, forbidden []fieldValue
	s3Required := []fieldValue{{"endpoint", raw.Endpoint}, {"bucket", raw.Bucket}}
	s3Optional := []fieldValue{
		{"prefix", raw.Prefix},
		{"region", raw.Region},
		{"storage_class", raw.StorageClass},
		{"credentials_file", raw.CredentialsFile},
	}
	host := fieldValue{"host", raw.Host}
	path := fieldValue{"path", raw.Path}
	switch raw.Type {
	case TypeS3:
		required = s3Required
		forbidden = []fieldValue{host, path}
	case TypeRemote:
		required = []fieldValue{host, path}
		forbidden = slices.Concat(s3Required, s3Optional)
	case TypeLocal:
		required = []fieldValue{path}
		forbidden = slices.Concat(s3Required, s3Optional, []fieldValue{host})
	case "":
		return nil, fmt.Errorf("%s.type: required", field)
	default:
		return nil, fmt.Errorf("%s.type: %q must be %q, %q, or %q", field, raw.Type, TypeS3, TypeRemote, TypeLocal)
	}
	for _, f := range required {
		if f.value == "" {
			return nil, fmt.Errorf("%s.%s: required when type is %q", field, f.name, raw.Type)
		}
	}
	for _, f := range forbidden {
		if f.value != "" {
			return nil, fmt.Errorf("%s.%s: cannot have a value when type is %q", field, f.name, raw.Type)
		}
	}
	credentialsFile := raw.CredentialsFile
	switch raw.Type {
	case TypeS3:
		if err := checkHTTPURL(raw.Endpoint); err != nil {
			return nil, fmt.Errorf("%s.endpoint: %w", field, err)
		}
		if credentialsFile == "" {
			credentialsFile = filepath.Join(dir, raw.Name+".credentials")
		} else if err := checkAbsolutePath(credentialsFile); err != nil {
			return nil, fmt.Errorf("%s.credentials_file: %w", field, err)
		}
	case TypeLocal:
		if err := checkAbsolutePath(raw.Path); err != nil {
			return nil, fmt.Errorf("%s.path: %w", field, err)
		}
	}

	return &Destination{
		Name:            raw.Name,
		Type:            raw.Type,
		Endpoint:        raw.Endpoint,
		Bucket:          raw.Bucket,
		Prefix:          raw.Prefix,
		Region:          raw.Region,
		StorageClass:    raw.StorageClass,
		CredentialsFile: credentialsFile,
		Host:            raw.Host,
		Path:            raw.Path,
	}, nil
}
