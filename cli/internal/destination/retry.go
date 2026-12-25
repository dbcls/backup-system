package destination

import (
	"context"
	"time"
)

// defaultRetryWaits are the times that a destination waits before it sends a
// request again after a failure that can pass, such as a lost connection.
// A destination gives up after the last wait.
var defaultRetryWaits = []time.Duration{5 * time.Second, 15 * time.Second, 45 * time.Second, 135 * time.Second}

// retry calls fn until fn returns no error, fn returns an error that cannot
// pass, the context is done, or the waits end.
func retry(ctx context.Context, waits []time.Duration, temporary func(error) bool, fn func() error) error {
	for attempt := 0; ; attempt++ {
		err := fn()
		if err == nil || ctx.Err() != nil || attempt >= len(waits) || !temporary(err) {
			return err
		}
		timer := time.NewTimer(waits[attempt])
		select {
		case <-ctx.Done():
			timer.Stop()

			return ctx.Err()
		case <-timer.C:
		}
	}
}
