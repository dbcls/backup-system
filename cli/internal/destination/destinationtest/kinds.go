package destinationtest

import (
	"testing"

	"github.com/dbcls/backup-system/cli/internal/destination"
)

// PolicyName is the name of the directory of the destinations that the
// constructors of this package return.
const PolicyName = "daily"

// Kind is one type of destination.
type Kind struct {
	// Name is the value of the type in a configuration file.
	Name string
	// New returns a destination that has no files.
	New func(t *testing.T) destination.Destination
}

// Kinds returns the types of destination. A test of the code that uses a
// destination runs once for each type.
func Kinds() []Kind {
	return []Kind{
		{Name: "local", New: func(t *testing.T) destination.Destination { return NewLocal(t) }},
		{Name: "s3", New: func(t *testing.T) destination.Destination { return NewS3(t) }},
		{Name: "remote", New: func(t *testing.T) destination.Destination { return NewRemote(t) }},
	}
}

// NewLocal returns a destination in a new directory of the host.
func NewLocal(t *testing.T) *destination.Local {
	t.Helper()
	d, err := destination.NewLocal(t.TempDir(), PolicyName)
	if err != nil {
		t.Fatalf("NewLocal returned an error: %v", err)
	}

	return d
}
