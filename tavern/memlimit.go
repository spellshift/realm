package main

import (
	"errors"
	"fmt"
	"math"
	"os"
	"runtime/debug"
	"strconv"

	"github.com/KimMachineGun/automemlimit/memlimit"
	"realm.pub/tavern/internal/logging"
)

const defaultMemoryLimitRatio = 0.80

var memlimitLog = logging.For("app.memlimit")

func configureMemoryLimit() {
	_, _ = applyMemoryLimit(memlimit.FromCgroup)
}

func applyMemoryLimit(provider memlimit.Provider) (int64, error) {
	if provider == nil {
		provider = memlimit.FromCgroup
	}

	if val := os.Getenv("GOMEMLIMIT"); val != "" {
		memlimitLog.Info("GOMEMLIMIT is already set, skipping automatic configuration", "gomemlimit", val)
		return debug.SetMemoryLimit(-1), nil
	}

	rawAuto, hasAuto := os.LookupEnv("AUTOMEMLIMIT")
	if hasAuto && rawAuto == "off" {
		memlimitLog.Debug("AUTOMEMLIMIT is off, skipping automatic configuration")
		return debug.SetMemoryLimit(-1), nil
	}

	ratio := defaultMemoryLimitRatio
	var (
		limit int64
		err   error
	)
	if hasAuto && rawAuto == "" {
		limit, err = setLimitFromProvider(provider, ratio)
	} else {
		limit, err = memlimit.Set(
			memlimit.WithRatio(defaultMemoryLimitRatio),
			memlimit.WithProvider(provider),
		)
		if err == nil && hasAuto {
			if parsed, parseErr := strconv.ParseFloat(rawAuto, 64); parseErr == nil {
				ratio = parsed
			}
		}
	}

	if err != nil {
		if errors.Is(err, memlimit.ErrNoCgroup) || errors.Is(err, memlimit.ErrCgroupsNotSupported) {
			memlimitLog.Debug("skipping automatic GOMEMLIMIT outside cgroup", "error", err)
			return limit, nil
		}
		memlimitLog.Warn("failed to configure automatic GOMEMLIMIT", "error", err)
		return limit, err
	}

	if limit == math.MaxInt64 {
		memlimitLog.Debug("no cgroup memory limit detected, leaving GOMEMLIMIT unset")
		return limit, nil
	}

	memlimitLog.Info("configured automatic GOMEMLIMIT", "gomemlimit_bytes", limit, "ratio", ratio)
	return limit, nil
}

func setLimitFromProvider(provider memlimit.Provider, ratio float64) (int64, error) {
	snapshot := debug.SetMemoryLimit(-1)
	newLimit, err := memlimit.ApplyRatio(provider, ratio)()
	if err != nil {
		if errors.Is(err, memlimit.ErrNoLimit) {
			debug.SetMemoryLimit(math.MaxInt64)
			return math.MaxInt64, nil
		}
		return snapshot, fmt.Errorf("failed to set GOMEMLIMIT: %w", err)
	}
	if newLimit > math.MaxInt64 {
		newLimit = math.MaxInt64
	}
	debug.SetMemoryLimit(int64(newLimit))
	return int64(newLimit), nil
}
