# TSRFARM IoT Device Protocol & Data Contract v1

**Status:** Design-only contract; not implemented  
**Scope:** ESP32 Wi-Fi field node, open-field horticulture pilot, tank-fed single-zone irrigation

## 1. Transport selection

Use two supported transport profiles:

| Profile | When used | Transport |
|---|---|---|
| LAN-MQTT | Device and TSRFARM broker share a private LAN/VPN | MQTT 3.1.1 or 5.0 over TLS |
| WAN-HTTPS | Device reaches TSRFARM over the public internet through Cloudflare ingress | HTTPS POST to device ingestion API over 443 |

Do not expose PostgreSQL or broker administration ports. Do not assume a generic Cloudflare Tunnel hostname supports raw MQTT TCP from an ESP32. MQTT over WebSocket may be evaluated separately, but is not a pilot dependency.

## 2. Device identity and enrollment

A device must be provisioned in TSRFARM before it can submit telemetry.

Registry relationship:
- `iot_devices`: immutable device identity, status, type, firmware version.
- `device_credentials`: credential metadata, hash or protected secret reference, issue/revocation timestamps.
- `device_plot_assignments`: effective-dated mapping to an authorized plot.
- Tenant/farm/plot resolution is server-side.

Enrollment lifecycle:
`pending -> active -> suspended -> revoked`.

A device credential is unique per device and revocable. Never embed a shared fleet-wide secret in firmware. Never accept a client-provided tenant_id as authorization.

## 3. Telemetry envelope

Example only:

```json
{
  "schema_version": 1,
  "device_id": "TSR-ESP32-001",
  "sequence": 1024,
  "measured_at": "2026-12-27T05:00:00+07:00",
  "firmware_version": "0.1.0",
  "transport": "mqtt",
  "readings": [
    {
      "metric_code": "soil_moisture_1",
      "value": 42.5,
      "unit": "percent",
      "quality": "valid"
    },
    {
      "metric_code": "air_temperature",
      "value": 29.1,
      "unit": "Cel",
      "quality": "valid"
    },
    {
      "metric_code": "air_relative_humidity",
      "value": 76.0,
      "unit": "percent",
      "quality": "valid"
    },
    {
      "metric_code": "tank_low",
      "value": false,
      "unit": "boolean",
      "quality": "valid"
    }
  ]
}
```

The values are illustrative and not agronomic thresholds. Preserve raw ADC values and calibration version in diagnostic metadata when required to reproduce a reading.

## 4. Metric registry

Initial metric codes:
- `soil_moisture_1`, `soil_moisture_2`
- `air_temperature`, `air_relative_humidity`
- `soil_temperature`
- `water_ph`, `water_tds`, `water_turbidity` (only if included probes are confirmed)
- `tank_low`
- `pump_state`

Each metric definition must declare data type, canonical unit, measurement method, plausible range, quality states, calibration requirements and whether it is eligible for agronomic use.

Do not treat pH/TDS/turbidity as soil nutrient measurements. Do not use low-cost sensor readings as a fertilizer prescription without independent validation.

## 5. Idempotency, timestamp and validation

- Unique ingestion key: `(device_id, sequence)`.
- Sequence increases monotonically per device; wrap/reset behavior must be specified and handled.
- Device time is not authoritative; store server `received_at` independently.
- Reject malformed schema, unknown device, revoked credential, invalid metric code, impossible values and oversized payload.
- Apply bounded clock-skew policy; flag questionable timestamps rather than silently rewriting measured time.
- QoS 1 may redeliver; application-level deduplication is mandatory.
- Retried ingestion returns the prior accepted result for the same idempotency key.

## 6. Command envelope

Example:

```json
{
  "schema_version": 1,
  "command_id": "uuid",
  "device_id": "TSR-ESP32-001",
  "issued_at": "2026-12-27T05:10:00Z",
  "expires_at": "2026-12-27T05:11:00Z",
  "action": "pump_run",
  "parameters": {
    "max_runtime_seconds": 30
  }
}
```

Command rules:
- Backend authorization is checked against current tenant membership, plot assignment and permission.
- Command is persisted before dispatch.
- Device rejects expired, malformed, replayed or out-of-policy commands.
- Pump duration is bounded in firmware; backend cannot override hardware limits.
- No retained MQTT command messages.
- Device publishes a command-result event with accepted/rejected/completed/failed state.
- Every command and result is auditable.

## 7. Irrigation safety state machine

States:
`SAFE_OFF`, `MANUAL_READY`, `AUTO_READY`, `PUMP_RUNNING`, `FAULT_LOCKOUT`.

Transitions:
- Boot/reset/brownout -> `SAFE_OFF`.
- Valid sensors + tank OK + explicit operator action -> ready state.
- Auto policy may request pump only from `AUTO_READY`.
- Tank low, sensor invalid, overcurrent if measured, max runtime, watchdog, emergency stop -> `FAULT_LOCKOUT` or hardware OFF.
- Recovery requires fault resolution and explicit acknowledgement.
- Network failure alone must never keep the pump running.

Hardware emergency stop and pump power isolation are required; firmware checks are defense in depth, not the only safety control.

## 8. PostgreSQL mapping

Use the existing logical IoT domain in `docs/DATABASE_DESIGN.md`:
- `iot_devices`
- `device_credentials`
- `device_plot_assignments`
- `sensor_metrics`
- `sensor_readings`

Required constraints and controls:
- tenant-consistent composite foreign keys;
- RLS with fail-closed tenant context;
- no runtime role BYPASSRLS;
- credential revocation;
- unique device sequence/idempotency;
- append-oriented readings and actuator events;
- measured_at and received_at;
- bounded retention and query indexes.

No migration SQL is included until the active implementation branch and existing migration history have been inspected and the schema delta approved.

## 9. Acceptance tests

1. Unknown, suspended and revoked devices cannot ingest.
2. Device cannot write another tenant's plot or data.
3. Cross-tenant device ID guessing returns no data and no side effect.
4. Missing tenant context fails closed.
5. Pooled database connections do not leak tenant context.
6. Duplicate sequence is idempotent.
7. Out-of-order and clock-skewed samples are flagged.
8. Invalid metric units/ranges are rejected or quarantined.
9. Expired/replayed commands are rejected by firmware.
10. Tank-low, emergency stop, reset and sensor fault force pump OFF.
11. Network loss preserves local safety and queues telemetry.
12. Recovery uploads queued telemetry without duplicates.

## 10. Non-goals

- Vendor cloud dependency.
- Direct ESP32-to-PostgreSQL connection.
- Public unauthenticated MQTT.
- Remote pump operation without bounded command expiry.
- Autonomous fertilizer dosing.
- Claims of certified nutrient accuracy from low-cost probes.
- Automatic irrigation before field calibration and supervised acceptance.
