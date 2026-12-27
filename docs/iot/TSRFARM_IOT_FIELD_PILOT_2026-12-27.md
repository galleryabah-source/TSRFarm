# TSRFARM IoT Field Pilot — Procurement & Verification Specification

**Document date:** 2026-12-27  
**Status:** Design baseline / vendor verification only  
**Approval state:** Procurement NOT approved  
**Target:** One open-field horticulture pilot, one water tank, one irrigation zone, Wi-Fi  
**Budget ceiling:** IDR 5,000,000 (all-in planning ceiling)

## 1. Decision record

The pilot uses an ESP32-based controller and a self-hosted TSRFARM data path. The device is a field data-acquisition and local-control node; it is not the system of record. PostgreSQL remains the canonical store. No vendor cloud account is required for normal operation.

The pilot scope is intentionally limited to:
- two soil-moisture measurement points;
- air temperature and relative humidity;
- one soil/liquid temperature probe where supplied;
- indicative water-quality inputs (pH/TDS/turbidity) only if the included probes and analog front-end are confirmed;
- one tank-low float switch;
- one DC pump and one irrigation zone;
- local manual override, emergency stop, and dry-run protection;
- telemetry history, device health, and irrigation event history in TSRFARM.

This is not a professional weather station. Rainfall, wind speed/direction, solar radiation, and certified agronomic nutrient measurement are out of scope for this first pilot. NPK claims from low-cost probes must not drive fertilizer recommendations or automated dosing.

## 2. Preferred controller candidate

**Vendor/product:** KhursLabs Smart Agriculture PRO IoT Kit ESP32, SKU KS5001  
**Public listing:** https://khurslabs.com/smart-agriculture-pro-monitoring-control-tanaman-dengan-iot-kit-esp32-untuk-industri-pertanian-cerdas  
**Observed listing price:** IDR 950,000 (2026-12-27 web check; price and stock are not a quotation or purchase commitment).

The public listing describes:
- ESP32 DevKitC V4, 38-pin, Wi-Fi;
- LM2596 3A power conversion;
- ADS1115 16-bit ADC;
- DHT20 air temperature/humidity;
- DS18B20 temperature probe;
- pH, TDS and turbidity sensor inputs/probes;
- two soil-moisture inputs;
- DS3231 RTC;
- four relays;
- UART2, I2C and RS485 interfaces;
- free sample code and wiring for package 1/package 2.

**Important purchasing gate:** the listing does not sufficiently establish the exact package contents, connector pinout, sensor probe models, relay DC inductive-load rating, environmental protection, or calibration certificates. The vendor must confirm the selected package in writing before procurement. Do not assume every pictured sensor/probe is included.

## 3. Planning BOM

All amounts below are estimates for budgeting, not vendor quotations. Confirm actual specifications and prices before purchase.

| # | Item | Qty | Planning amount (IDR) | Verification note |
|---:|---|---:|---:|---|
| 1 | KhursLabs KS5001 Smart Agriculture PRO kit | 1 | 950,000 | Exact package contents and interfaces must be confirmed |
| 2 | IP65 controller enclosure with mounting plate | 1 | 250,000 | Confirm dimensions, glands and condensation management |
| 3 | 12V DC regulated power supply, nominal 10A | 1 | 180,000 | Final rating depends on pump startup/stall current |
| 4 | 12V DC water pump | 1 | 350,000 | Select after head, flow and duty-cycle calculation |
| 5 | DC MOSFET driver with inductive transient protection | 1 | 75,000 | Pump must not be driven directly from ESP32 GPIO |
| 6 | Tank-low float switch | 1 | 25,000 | Prefer normally-closed fail-safe wiring where practical |
| 7 | Fuse, holder and branch protection | 1 set | 40,000 | Size to cable and measured load |
| 8 | Radiation shield for air sensor | 1 | 100,000 | Prevent direct solar heating bias |
| 9 | Outdoor-rated cable and connectors | 1 set | 150,000 | UV and moisture resistance |
| 10 | Cable glands and conduit | 1 set | 100,000 | Outdoor installation |
| 11 | Irrigation hose, filter and fittings | 1 set | 350,000 | One zone; final size based on pump |
| 12 | Manual switch and emergency stop | 1 set | 60,000 | Physical pump isolation |
| 13 | Additional electrical protection | 1 set | 150,000 | Grounding, transient and enclosure provisions |
| 14 | microSD module and card | 1 set | 110,000 | Local telemetry queue, if compatible with selected controller |
| 15 | Shipping/price contingency | - | 150,000 | Planning allowance |
| | **Planning total** | | **3,040,000** | |
| | **Unallocated budget headroom** | | **1,960,000** | Do not spend without a revised approved BOM |

The total is calculated from the individual line items. The previous draft estimate of IDR 2,890,000 was arithmetically understated; the corrected planning total is IDR 3,040,000.

The unallocated headroom is not a spending target. It remains reserved for verified shipping, suitable pump sizing, better outdoor protection, or replacement of unsuitable included sensors.

## 4. Vendor comparison and procurement position

| Candidate | Role | Current decision | Required evidence |
|---|---|---|---|
| KhursLabs KS5001 | Integrated ESP32 controller/sensor kit | Preferred candidate | Package contents, wiring, relay rating, source/sample code, standalone operation |
| Generic ESP32 DevKit + separate modules | Lower-cost fallback | Not preferred for first pilot | More assembly and integration effort; must cost full set |
| NegeriHijau IoT Kit Smart Farming 1.4 | Alternative ready-made kit | Hold as comparison only | ESP32 model, open firmware, data protocol, pump voltage/current, sensor calibration |
| Bisaioti 8-in-1 RS485 soil probe | Optional future sensor | Excluded from pilot BOM | Full Modbus register map, baud/parity, address, accuracy and calibration evidence |

References:
- KhursLabs KS5001: https://khurslabs.com/smart-agriculture-pro-monitoring-control-tanaman-dengan-iot-kit-esp32-untuk-industri-pertanian-cerdas
- NegeriHijau electronics/IoT catalogue: https://negerihijau.com/index.php/product-category/elektronik-iot/
- Bisaioti 8-in-1 product listing: obtain exact URL and datasheet from vendor before evaluation.

A listing, product title, or marketing statement is not proof of MQTT/API compatibility. The device must be programmable and able to publish directly to a TSRFARM-controlled endpoint.

## 5. Vendor questionnaire — mandatory before purchase

### A. Exact kit contents
1. Confirm the exact KS5001 package/variant and attach a packing list.
2. Are both soil-moisture probes included? Provide probe model and cable length.
3. Are DHT20, DS18B20, pH, TDS and turbidity probes included, or are some only supported inputs?
4. Is the ESP32 DevKitC V4 included, and is it user-programmable?
5. Is the four-relay board included? Provide schematic and terminal mapping.
6. Is the microSD interface included, or is it an external add-on?

### B. Electrical and field safety
7. Provide supply voltage/current limits and LM2596 thermal/current derating guidance.
8. Provide each relay's DC resistive and inductive-load ratings. Do not provide only an AC rating.
9. Can the pump be switched through a separate MOSFET driver? Provide recommended flyback/transient protection.
10. What enclosure/IP rating is supplied? If none, confirm outdoor enclosure is not included.
11. Provide wiring diagram for tank-low float switch and fail-safe pump shutdown.

### C. Firmware and protocol openness
12. Provide source code, library list, board definition and build instructions.
13. Can firmware be replaced without vendor cloud, mobile app, license key or activation?
14. Can the device connect to a customer-owned Wi-Fi network and customer-owned MQTT broker?
15. Confirm MQTT 3.1.1/5.0 client support or provide a documented way to add it.
16. Confirm TLS certificate validation and unique per-device credentials can be implemented.
17. Provide payload examples and pin mapping.
18. Confirm no mandatory outbound connection to a vendor cloud.

### D. Sensor quality and calibration
19. Provide model, measurement range, output type, accuracy, repeatability and operating conditions for each probe.
20. Provide calibration procedure and any factory calibration report.
21. Confirm whether pH/TDS/turbidity probes require separate conditioning solutions or maintenance.
22. Confirm the soil-moisture probe is capacitive and provide a soil-specific calibration procedure.

### E. Commercial terms
23. Confirm final price, tax, shipping to the pilot location, stock and lead time.
24. Confirm warranty, DOA replacement, spare-part availability and technical support.
25. Confirm return terms if the delivered package does not match the written packing list.

## 6. Integration architecture

### Preferred local-network path
ESP32 -> Wi-Fi LAN -> private Mosquitto broker -> TSRFARM ingestion worker/API -> PostgreSQL -> TSRFARM dashboard.

MQTT broker ports must remain private. No anonymous access. Use per-device identity and ACL.

### Remote-network path
If the field Wi-Fi and TSRFARM server are not on the same private LAN, do not expose raw MQTT TCP ports through Cloudflare Tunnel as if they were ordinary HTTP services. Use HTTPS on port 443 through the existing Cloudflare-protected application ingress for device telemetry, or explicitly validate a supported MQTT-over-WebSocket design before enabling it.

Cloudflare Tunnel remains the ingress boundary; PostgreSQL and broker management ports remain private. No Vercel dependency.

### Trust and tenant mapping
- Device sends device_id, sequence, measured_at, firmware_version and sensor values.
- Backend authenticates the device credential.
- Backend resolves device_id -> tenant_id/farm_id/plot_id from the server-side registry.
- Ignore/reject tenant_id supplied by the device as an authority.
- Validate schema, units, ranges, timestamp skew, payload size and rate.
- Deduplicate on device_id + sequence.
- Persist measured_at and received_at separately.
- Use a transaction and append-only event/audit evidence for actuator commands and outcomes.

## 7. MQTT topic contract

Use device-scoped topics; tenant ownership is resolved by the backend registry, not by trusting a topic segment supplied by the device.

- `tsrfarm/v1/device/{device_id}/telemetry` — device publishes, ingestion subscribes.
- `tsrfarm/v1/device/{device_id}/status` — device publishes, ingestion subscribes.
- `tsrfarm/v1/device/{device_id}/event` — device publishes, ingestion subscribes.
- `tsrfarm/v1/device/{device_id}/command` — backend publishes, device subscribes.
- `tsrfarm/v1/device/{device_id}/command-result` — device publishes, backend subscribes.

Use QoS 1 for telemetry and command delivery, application-level idempotency for duplicates, and no retained actuator commands. Every command must contain command_id, issued_at, expires_at, action, and bounded parameters. A stale command must be rejected locally.

## 8. PostgreSQL alignment

The repository's logical database baseline already defines the IoT domain as:
- `iot_devices`
- `device_credentials`
- `device_plot_assignments`
- `sensor_metrics`
- `sensor_readings`

The implementation must extend these canonical concepts rather than introduce parallel table names without a reviewed design decision.

Required properties:
- Tenant ownership on all tenant-owned rows.
- Composite unique/FK constraints for tenant-consistent device/plot relationships.
- RLS enabled and tested, including missing tenant context and pooled connections.
- Runtime database role is not table owner and has no BYPASSRLS.
- Device credentials are hashed or stored as protected secret references; never plaintext in telemetry tables.
- Unique idempotency key for each device sequence.
- Typed metric code/value/unit/quality metadata; preserve raw payload only when justified.
- Store measured_at and received_at.
- Time partitioning only after measured volume justifies it.
- Retention policy and tenant export/deletion behavior must be defined.

No production migration is authorized by this document.

## 9. Firmware safety contract

Firmware should be implemented in a separate feature branch after hardware pinout and package contents are confirmed.

Required modules:
- sensor acquisition and calibration;
- Wi-Fi connection manager;
- MQTT client for private LAN;
- HTTPS telemetry fallback for remote field networks;
- local queue with sequence numbers;
- device health/watchdog;
- irrigation policy;
- safety interlock;
- command validation and result reporting.

Hard safety rules:
1. Pump output defaults OFF at boot, watchdog reset, brownout and sensor fault.
2. Tank-low input blocks pump activation.
3. Hardware emergency stop interrupts pump power independently of firmware.
4. Pump runtime has a strict maximum and cooldown.
5. A network loss never causes pump to remain ON indefinitely.
6. Remote command must be authenticated, unexpired, bounded and idempotent.
7. Manual override is explicit and recorded.
8. Firmware update must be signed/verified before any OTA process is enabled.

Automatic irrigation stays disabled until sensor calibration and a supervised water-flow test pass.

## 10. Acceptance gates

### Gate A — vendor verification
- Written packing list matches KS5001 description.
- Wiring/pinout and sample firmware received.
- Electrical ratings and pump interface validated.
- Standalone operation without vendor cloud confirmed.
- Final delivered price fits IDR 5,000,000 all-in.

### Gate B — bench test
- All delivered sensors are read reliably.
- Soil-moisture calibration recorded for pilot soil.
- Tank-low input safely disables pump.
- Emergency stop physically interrupts pump power.
- No pump operation on boot, reset or fault.

### Gate C — platform integration
- Device enrollment and credential revocation tested.
- MQTT local path or HTTPS remote path works without vendor cloud.
- Duplicate/replayed telemetry does not duplicate stored readings.
- Cross-tenant read/write probes fail safely.
- Broker and database ports remain private.
- Dashboard displays measured values with timestamps and quality state.

### Gate D — supervised field trial
- Seven consecutive days of field operation.
- Offline buffering and recovery demonstrated.
- Pump flow, pressure, current and maximum runtime measured.
- Calibration and agronomy thresholds reviewed before auto mode.

## 11. Procurement authorization

**Current status: NOT APPROVED.**

This document authorizes only technical planning and vendor verification. It does not authorize:
- order placement;
- payment or deposit;
- purchase commitment;
- production database migration;
- production deployment;
- automatic irrigation activation.

A separate explicit approval is required after written vendor responses, final quotation, delivery cost, and final BOM review.

## 12. Change history

- 2026-12-27: Initial pilot specification; corrected arithmetic total to IDR 3,040,000; clarified remote MQTT/Cloudflare ingress limitation; procurement remains unapproved.
