import { test } from "node:test";
import assert from "node:assert/strict";
import { defaultMonitorPreferences, monitorStatus, restoreMonitorPreferences, validThresholds, type MonitorSample } from "../src/app/monitor-model.ts";

test("monitor status distinguishes failures, missing checks, and threshold boundaries", () => {
  const options = defaultMonitorPreferences;
  const sample: MonitorSample = {
    hostname: null, cpuPercent: 80, memory: null, swap: null, disks: [], load: null,
    uptimeSeconds: null, temperatureC: null,
  };
  assert.equal(monitorStatus(undefined, options), "pending");
  assert.equal(monitorStatus({ at: 0, error: "Authentication failed" }, options), "failed");
  assert.equal(monitorStatus({ at: 0, sample }, options), "warning");
  assert.equal(monitorStatus({ at: 0, sample: { ...sample, cpuPercent: 95 } }, options), "critical");
  assert.equal(monitorStatus({ at: 0, sample: { ...sample, cpuPercent: 79 } }, options), "healthy");
});

test("monitor preferences deduplicate hosts and recover from invalid thresholds", () => {
  assert.deepEqual(restoreMonitorPreferences('{"watched":["a","a","b"],"warning":70,"critical":92}'),
    { watched: ["a", "b"], warning: 70, critical: 92 });
  assert.deepEqual(restoreMonitorPreferences('{"watched":["a"],"warning":99,"critical":10}'), defaultMonitorPreferences);
  assert.equal(validThresholds(80, 80), false);
  assert.equal(validThresholds(90, 101), false);
});
