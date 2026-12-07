package main

import (
	"bytes"
	"context"
	"errors"
	"io"
	"math"
	"os"
	"runtime/debug"
	"testing"

	"github.com/KimMachineGun/automemlimit/memlimit"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"realm.pub/tavern/internal/logging"
)

func unsetTestEnv(t *testing.T, key string) {
	t.Helper()
	prev, hadPrev := os.LookupEnv(key)
	require.NoError(t, os.Unsetenv(key))
	t.Cleanup(func() {
		if hadPrev {
			_ = os.Setenv(key, prev)
			return
		}
		_ = os.Unsetenv(key)
	})
}

func setBaselineMemoryLimit(t *testing.T, limit int64) {
	t.Helper()
	prev := debug.SetMemoryLimit(limit)
	t.Cleanup(func() {
		debug.SetMemoryLimit(prev)
	})
}

func captureMemlimitLogs(t *testing.T) *bytes.Buffer {
	t.Helper()
	var buf bytes.Buffer
	require.NoError(t, logging.Configure(logging.Options{
		Spec:   "prod",
		Format: logging.FormatJSON,
		Output: &buf,
	}))
	t.Cleanup(func() {
		_ = logging.Configure(logging.Options{Spec: "dev"})
	})
	return &buf
}

func TestApplyMemoryLimit(t *testing.T) {
	containerLimit := uint64(512 << 20)

	t.Run("ExplicitGOMEMLIMITIsRespected", func(t *testing.T) {
		const baseline int64 = 256 << 20
		setBaselineMemoryLimit(t, baseline)
		t.Setenv("GOMEMLIMIT", "400MiB")
		unsetTestEnv(t, "AUTOMEMLIMIT")

		providerCalled := false
		limit, err := applyMemoryLimit(func() (uint64, error) {
			providerCalled = true
			return containerLimit, nil
		})

		require.NoError(t, err)
		assert.False(t, providerCalled)
		assert.Equal(t, baseline, limit)
		assert.Equal(t, baseline, debug.SetMemoryLimit(-1))
	})

	t.Run("ExplicitGOMEMLIMITOverridesInvalidAUTOMEMLIMIT", func(t *testing.T) {
		const baseline int64 = 256 << 20
		setBaselineMemoryLimit(t, baseline)
		t.Setenv("GOMEMLIMIT", "400MiB")
		t.Setenv("AUTOMEMLIMIT", "invalid")

		providerCalled := false
		limit, err := applyMemoryLimit(func() (uint64, error) {
			providerCalled = true
			return containerLimit, nil
		})

		require.NoError(t, err)
		assert.False(t, providerCalled)
		assert.Equal(t, baseline, limit)
		assert.Equal(t, baseline, debug.SetMemoryLimit(-1))
	})

	t.Run("AppliesDefaultRatioToCgroupLimit", func(t *testing.T) {
		setBaselineMemoryLimit(t, math.MaxInt64)
		unsetTestEnv(t, "GOMEMLIMIT")
		unsetTestEnv(t, "AUTOMEMLIMIT")
		logBuf := captureMemlimitLogs(t)

		limit, err := applyMemoryLimit(memlimit.Limit(containerLimit))

		expected := int64(float64(containerLimit) * defaultMemoryLimitRatio)
		require.NoError(t, err)
		assert.Equal(t, expected, limit)
		assert.Equal(t, expected, debug.SetMemoryLimit(-1))

		records := parseMainTestJSONLines(t, logBuf)
		require.Len(t, records, 1)
		assert.Equal(t, "configured automatic GOMEMLIMIT", records[0]["message"])
		assert.Equal(t, float64(expected), records[0]["gomemlimit_bytes"])
		assert.Equal(t, defaultMemoryLimitRatio, records[0]["ratio"])
	})

	t.Run("EmptyAUTOMEMLIMITUsesDefaultRatio", func(t *testing.T) {
		setBaselineMemoryLimit(t, math.MaxInt64)
		unsetTestEnv(t, "GOMEMLIMIT")
		t.Setenv("AUTOMEMLIMIT", "")
		logBuf := captureMemlimitLogs(t)

		limit, err := applyMemoryLimit(memlimit.Limit(containerLimit))

		expected := int64(float64(containerLimit) * defaultMemoryLimitRatio)
		require.NoError(t, err)
		assert.Equal(t, expected, limit)
		assert.Equal(t, expected, debug.SetMemoryLimit(-1))

		val, ok := os.LookupEnv("AUTOMEMLIMIT")
		assert.True(t, ok)
		assert.Equal(t, "", val)

		records := parseMainTestJSONLines(t, logBuf)
		require.Len(t, records, 1)
		assert.Equal(t, "configured automatic GOMEMLIMIT", records[0]["message"])
		assert.Equal(t, float64(expected), records[0]["gomemlimit_bytes"])
		assert.Equal(t, defaultMemoryLimitRatio, records[0]["ratio"])
	})

	t.Run("NoCgroupOrUnsupportedIsNoOp", func(t *testing.T) {
		for _, providerErr := range []error{memlimit.ErrNoCgroup, memlimit.ErrCgroupsNotSupported} {
			t.Run(providerErr.Error(), func(t *testing.T) {
				const baseline int64 = 300 << 20
				setBaselineMemoryLimit(t, baseline)
				unsetTestEnv(t, "GOMEMLIMIT")
				unsetTestEnv(t, "AUTOMEMLIMIT")

				limit, err := applyMemoryLimit(func() (uint64, error) {
					return 0, providerErr
				})

				require.NoError(t, err)
				assert.Equal(t, baseline, limit)
				assert.Equal(t, baseline, debug.SetMemoryLimit(-1))
			})
		}
	})

	t.Run("ProviderErrorPreservesCurrentLimit", func(t *testing.T) {
		const baseline int64 = 300 << 20
		setBaselineMemoryLimit(t, baseline)
		unsetTestEnv(t, "GOMEMLIMIT")
		unsetTestEnv(t, "AUTOMEMLIMIT")

		boom := errors.New("cgroup read failed")
		limit, err := applyMemoryLimit(func() (uint64, error) {
			return 0, boom
		})

		require.ErrorIs(t, err, boom)
		assert.Equal(t, baseline, limit)
		assert.Equal(t, baseline, debug.SetMemoryLimit(-1))
	})

	t.Run("UnlimitedCgroupResetsFiniteBaselineToUnset", func(t *testing.T) {
		for _, autoVal := range []string{"<unset>", ""} {
			t.Run("automemlimit="+autoVal, func(t *testing.T) {
				setBaselineMemoryLimit(t, 256<<20)
				unsetTestEnv(t, "GOMEMLIMIT")
				if autoVal == "<unset>" {
					unsetTestEnv(t, "AUTOMEMLIMIT")
				} else {
					t.Setenv("AUTOMEMLIMIT", autoVal)
				}

				limit, err := applyMemoryLimit(func() (uint64, error) {
					return 0, memlimit.ErrNoLimit
				})

				require.NoError(t, err)
				assert.Equal(t, int64(math.MaxInt64), limit)
				assert.Equal(t, int64(math.MaxInt64), debug.SetMemoryLimit(-1))
			})
		}
	})

	t.Run("AUTOMEMLIMITOverridesRatio", func(t *testing.T) {
		setBaselineMemoryLimit(t, math.MaxInt64)
		unsetTestEnv(t, "GOMEMLIMIT")
		t.Setenv("AUTOMEMLIMIT", "0.75")
		logBuf := captureMemlimitLogs(t)

		limit, err := applyMemoryLimit(memlimit.Limit(containerLimit))

		expected := int64(float64(containerLimit) * 0.75)
		require.NoError(t, err)
		assert.Equal(t, expected, limit)
		assert.Equal(t, expected, debug.SetMemoryLimit(-1))

		records := parseMainTestJSONLines(t, logBuf)
		require.Len(t, records, 1)
		assert.Equal(t, float64(expected), records[0]["gomemlimit_bytes"])
		assert.Equal(t, 0.75, records[0]["ratio"])
	})

	t.Run("AUTOMEMLIMITOffSkipsConfiguration", func(t *testing.T) {
		const baseline int64 = 300 << 20
		setBaselineMemoryLimit(t, baseline)
		unsetTestEnv(t, "GOMEMLIMIT")
		t.Setenv("AUTOMEMLIMIT", "off")

		providerCalled := false
		limit, err := applyMemoryLimit(func() (uint64, error) {
			providerCalled = true
			return containerLimit, nil
		})

		require.NoError(t, err)
		assert.False(t, providerCalled)
		assert.Equal(t, baseline, limit)
		assert.Equal(t, baseline, debug.SetMemoryLimit(-1))
	})

	t.Run("InvalidAUTOMEMLIMITPreservesCurrentLimit", func(t *testing.T) {
		for _, raw := range []string{"invalid", "0", "-0.5", "1.5"} {
			t.Run("val="+raw, func(t *testing.T) {
				const baseline int64 = 300 << 20
				setBaselineMemoryLimit(t, baseline)
				unsetTestEnv(t, "GOMEMLIMIT")
				t.Setenv("AUTOMEMLIMIT", raw)

				limit, err := applyMemoryLimit(memlimit.Limit(containerLimit))

				require.Error(t, err)
				assert.Equal(t, baseline, limit)
				assert.Equal(t, baseline, debug.SetMemoryLimit(-1))
			})
		}
	})
}

func TestAppHelpSkipsMemoryLimitConfiguration(t *testing.T) {
	const baseline int64 = 256 << 20
	setBaselineMemoryLimit(t, baseline)
	unsetTestEnv(t, "GOMEMLIMIT")
	unsetTestEnv(t, "AUTOMEMLIMIT")

	app := newApp(context.Background())
	app.Writer = io.Discard
	require.NoError(t, app.Run([]string{"tavern", "--help"}))
	assert.Equal(t, baseline, debug.SetMemoryLimit(-1))
}
