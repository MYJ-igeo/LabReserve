# LabReserve

LabReserve is a web application for booking shared laboratory instruments and recording actual usage. Sprint 1 established the Express project, DynamoDB model and sample data, and the AWS network and instance permissions. Sprint 2 added live instrument browsing, availability queries, and booking creation with database-enforced slot uniqueness. Sprint 3 completes browser booking, usage recording and history, and the load balancer health endpoint. Sprint 4 deploys the application behind an AWS ALB with multi-AZ automatic scaling.

## Run locally

Use Node.js 22 or newer. Configure an AWS CLI profile for the project account if you want to run the database commands.

```sh
npm ci
cp .env.example .env
npm start
```

Open http://localhost:3000 to see the instrument catalog. Names link to instrument details and date availability. Express serves HTML, JavaScript, and CSS from `public/`, with API routes under `/api`. A working AWS profile is required for the API's DynamoDB calls. The detail page lets users reserve a free slot and record actual usage for an ended reservation. Usage history refreshes after saving. All displayed and entered times use America/New_York.

```sh
npm run seed
npm run db:check
```

The seed command adds six sample instruments. It skips existing instrument IDs so a retry preserves any later changes. The check command reads both table statuses and the sample instrument catalog.

## API

| Method and path | Result |
| --- | --- |
| GET /api | Service name, version, and status |
| GET /api/instruments | Array of instruments, sorted by name |
| GET /api/instruments/:id | One instrument, or 404 |
| GET /api/instruments/:id/slots?date=YYYY-MM-DD | Eight hourly slots, instrument availability, and time zone |
| POST /api/bookings | Persist a booking, or report a validation error or conflict |
| GET /api/instruments/:id/bookings?date=YYYY-MM-DD | Ended reservations for the usage form, including those without a usage record |
| PUT /api/bookings/:instrumentId/:slot/usage | Save or replace usage on an existing ended reservation |
| GET /api/instruments/:id/history | Ended reservations with usage, newest reservation first |
| GET /health | Plain text `OK`, HTTP 200, without querying DynamoDB |

Instrument objects use `instrumentId`, `name`, `room`, and `status`. Availability includes `hour`, `slot`, `startTime`, `endTime`, `status`, `booked`, `past`, and `bookable` for each slot. Status is `available`, `booked`, `past`, or `unavailable`. An unavailable instrument has no bookable slots. Times are interpreted in America/New_York regardless of the server's own time zone.

Example booking request body:

```json
{
  "instrumentId": "microscope-01",
  "date": "2026-12-01",
  "hour": 10,
  "displayName": "Student",
  "purpose": "Sample observation"
}
```

Hours may be integers or one- or two-digit numeric strings. The API trims the display name and purpose, validates calendar dates and allowed hours, checks the instrument, and rejects slots that have already started. Success returns 201 with the saved booking. Errors return a JSON `error` message and `code`: 400 for invalid input or past slots, 404 for an unknown instrument, and 409 with `SLOT_TAKEN` or `INSTRUMENT_UNAVAILABLE` for the corresponding conflict.

Both availability and instrument reads use strongly consistent DynamoDB reads. The API follows DynamoDB pagination. Booking creation uses one conditional Put operation on the instrument-and-slot key. A repeated request for an already booked slot returns 409 and preserves the existing record.

## Verify Sprint 2

```sh
npm test
npm run verify:sprint2
```

The test suite checks calendar validation, New York time boundaries and daylight saving seasons, pagination, API responses, and conditional booking behavior without AWS access. The live verifier requires AWS permissions to read the project tables and create and delete verification records. It creates uniquely named temporary instruments, launches two independent local server processes, checks two-request and twenty-request booking races against DynamoDB, then cleans up its fixtures. The resulting record is saved in `infra/sprint2-verification.json`.

Browser checks covered the real six-instrument catalog, unavailable instruments, date availability, a 390px mobile layout, error recovery, and safe display of instrument names as text.

## Usage records and browser flow

Choose a free radio-button slot on the detail page, enter a name and purpose, and confirm. Booked and started slots are disabled. An unavailable instrument hides the reservation form. Success refreshes availability. A slot taken by another page returns a clear conflict message and refreshes the choices; submissions are disabled while a request is pending.

To record use, select the date of an ended reservation under Record instrument use, choose the reservation, and enter actual start/end, completion status and optional issue notes. The form pre-fills the reserved times or the existing record. Saving also supports editing an existing record. History shows actual times, completion and visible issue notes; user text is rendered as text rather than HTML.

The usage API body is:

```json
{
  "actualStart": "2026-11-30T10:05:00-05:00",
  "actualEnd": "2026-11-30T10:55:00-05:00",
  "completed": false,
  "issueNotes": "Lamp flickered. Check before next use."
}
```

Encode the slot in the URL, for example `/api/bookings/microscope-01/2026-11-30%2310/usage`. Start/end must be valid ISO timestamps with an explicit zone, end cannot precede start, and neither can be in the future. `completed` is a boolean; optional notes are limited to 2,000 characters. Times are stored in UTC. Usage can be recorded only after the reserved hour ends. Invalid fields return 400, a missing booking returns 404, and a conditional update prevents creating a new booking if the reservation disappears during saving. The original reservation attributes are preserved.

The day-reservations endpoint returns all ended bookings for that date, allowing users to choose a reservation without an existing usage record. History returns only ended bookings that have usage. Queries follow all DynamoDB pages. This classroom prototype uses display names, without accounts or per-user booking ownership.

## Verify Sprint 3

```sh
npm test
npm run verify:sprint3
```

The regression suite includes the Sprint 2 checks and usage validation, missing/deleted bookings, preserving reservation fields, history pagination and ordering, New York time conversion, and a health check with database access unavailable. The live verifier creates uniquely named temporary instruments and past reservations, exercises real DynamoDB saves, edits, history and invalid cases, and removes its fixtures. Its report is `infra/sprint3-verification.json`.

For manual browser verification, run `npm run verify:sprint3 -- --browser` and open the printed URL. Past reservations are deliberately created as test fixtures because normal booking rejects past times. Press Enter in that terminal after browser checks to remove the fixtures and stop the temporary server. No AWS infrastructure is launched by the verifier.

## Project structure

```text
public/       Browser pages and assets
routes/       Instrument, availability, and booking API routes
db/           DynamoDB client, queries, slot rules, and sample instruments
scripts/      Seed and database verification commands
test/         API, usage and time-rule regression tests
infra/        AWS infrastructure definition and verification record
app.js        Express middleware and route configuration
server.js     Express server entry point
```

## DynamoDB model

Both tables use on-demand billing in us-east-1.

| Table | Partition key | Sort key | Attributes |
| --- | --- | --- | --- |
| LabReserve-Instruments | instrumentId (String) | — | name, room, status |
| LabReserve-Bookings | instrumentId (String) | slot (String) | displayName, purpose, createdAt, usage |

Instrument status is `available` or `unavailable`. A usage object belongs to an existing booking and contains `actualStart`, `actualEnd`, `completed`, and `issueNotes`. Actual times and createdAt use ISO 8601 timestamps with an explicit offset or UTC.

Booking hours are 09:00 through 17:00 in America/New_York. There are eight fixed one-hour slots, beginning at 09:00 through 16:00. Store the slot as `YYYY-MM-DD#HH` with a two-digit hour. For example, `2026-11-20#10` identifies 10:00–11:00 local time on November 20.

The composite booking key identifies one instrument and one slot. The booking API must insert with a conditional write using `attribute_not_exists(instrumentId)`, so an existing reservation cannot be overwritten. The database condition is evaluated against the item identified by both key values.

### Access patterns

List the small instrument catalog with Scan. Read one instrument with GetItem. Query Bookings with an instrumentId and a sort-key prefix such as `2026-11-20#` for the day's reservations. Query an instrument's bookings in reverse sort-key order for recent history, and paginate as needed. Update usage on the exact booking key with a condition that the booking exists.

Before accepting a booking, validate the instrument status, local date, allowed hour, name and purpose. The server rejects started or past slots in the project time zone. Instruments currently have no administrative status-editing workflow.

## AWS infrastructure

The CloudFormation template `infra/sprint1.json` defines a custom VPC, two public subnets in us-east-1a and us-east-1b, an internet gateway, a shared public route table, ALB and EC2 security groups, the two DynamoDB tables, and an EC2 instance profile with table-specific permissions.

The VPC uses 10.20.0.0/16 and the subnets use 10.20.1.0/24 and 10.20.2.0/24. This keeps the project distinct from the existing course homework VPC.

The ALB security group accepts HTTP on port 80. EC2 accepts application traffic on port 3000 only from the ALB security group. SSH is disabled in this initial configuration. Outbound traffic allows dependency downloads and AWS service requests. Both subnets assign public IPv4 addresses and route 0.0.0.0/0 to the internet gateway.

The EC2 role can read instrument records and read or modify booking records in the two project tables. The seed command runs with the developer's AWS profile. The SDK uses its default credential chain, including the EC2 instance profile when deployed.

Deployment identifiers are in [infra/deployed-resources.json](infra/deployed-resources.json). The [Sprint 1 verification record](infra/sprint1-verification.json) contains the local checks, network checks, and successful SDK tests from temporary EC2 instances in both Availability Zones.

```sh
aws cloudformation deploy --region us-east-1 \
  --stack-name labreserve-sprint1 \
  --template-file infra/sprint1.json \
  --capabilities CAPABILITY_IAM \
  --tags Project=LabReserve
aws cloudformation describe-stacks --region us-east-1 \
  --stack-name labreserve-sprint1 --query 'Stacks[0].Outputs'
```

Collaborators can use pull requests to review each other's changes. Keep local environment files and AWS credentials out of Git.

## Sprint 5: cancellation and final demonstration

The detail page lists reservations for the selected availability date. A future reservation has a Cancel button, an explicit confirmation, and a Keep reservation option. Successful cancellation refreshes the reservation list and availability. Started and past reservations cannot be cancelled. Instruments that later become unavailable can still have their future reservations cancelled.

`GET /api/instruments/:id/reservations?date=YYYY-MM-DD` returns reservations with `cancellable` and `cancellationToken`. `DELETE /api/bookings/:instrumentId/:slot` accepts JSON `{ "cancellationToken": "revision from the list" }`. Encode the `#` in the slot as `%23`. New bookings receive a UUID `bookingId`; older bookings use their original `createdAt` revision. A conditional delete checks that the revision still matches, so a stale page cannot remove a replacement reservation at the same key. Past/invalid requests return 400, missing bookings 404 and changed revisions 409. This revision is a concurrency guard, not authentication. The classroom prototype still has no accounts or ownership controls.

Run `npm test` for the 26-test regression suite. Cancellation tests include releasing and rebooking a slot, protecting past records, legacy records, stale revisions and unrelated bookings. The existing booking, usage, history and time-zone tests remain included.

For a clean presentation fixture, run `node --env-file-if-exists=.env scripts/demo-sprint5.js`. It prints the live detail URL and dates, creates one uniquely named temporary instrument and an explicit ended reservation, then waits. Book future slots through the normal page, demonstrate cancellation, and record usage against the prepared past booking. Press Enter in that terminal after the demo to remove only that demo instrument and its reservations. If the terminal is forcibly closed, run `node --env-file-if-exists=.env scripts/demo-sprint5.js --cleanup <printed-instrument-id>`. Cleanup refuses instruments without the Sprint 5 marker. Do not use real student reservations as demo data.

Presentation materials cover the timeline, completed features, actual deployed architecture, database concurrency, measured scaling and recovery results, challenges, limitations and AI assistance. The speaking split is a proposed presentation plan, not a record of code authorship. Both teammates must rehearse together before the final presentation. Saved scaling measurements and screenshots provide the fallback; do not rerun the disruptive load/failure verifier during the presentation.

The Route 53 bonus requires a team-owned domain. No domain purchase or public hosted zone has been created for Sprint 5 while the domain choice is pending. The application remains accessible at its ALB URL. The existing deployment instructions below can deploy an approved `origin/main` version without changing the database or network design.

## Sprint 4 AWS deployment

The deployed address and resource identifiers are recorded in `infra/sprint4-resources.json`. The application runs behind an internet-facing HTTP ALB. Two Ubuntu 24.04 `t3.micro` instances normally run across us-east-1a and us-east-1b; the ASG has min 2, desired 2 and max 4, ELB health checks, a 600-second startup grace period and a 50% average CPU target. EC2 detailed monitoring provides one-minute CPU data. Application and database calls remain stateless across instances.

The launch template requires IMDSv2, encrypts the 12 GiB gp3 root volume, uses the existing EC2 security group and instance profile, and runs `infra/bootstrap/user-data.sh`. It installs a pinned, checksum-verified Node.js 22 release, downloads the application archive and installs dependencies with `npm ci`. A non-root systemd service starts the application, restarts it after a crash and starts it after reboot. Port 3000 accepts only the ALB security group; no SSH port is opened. Systems Manager is used for scoped deployment checks and fault tests.

The source repository stays private. A Git archive of `origin/main` is uploaded to an encrypted, versioned private S3 bucket; its commit and SHA-256 are pinned in the launch template. The instance role can read only the release prefix and retains its table-specific DynamoDB permissions. User data contains neither a GitHub token nor long-lived AWS credentials. This replaces an unauthenticated clone of the private repository with a repeatable source release.

Deploy with an AWS identity allowed to manage the project stack and its resources, plus Python 3, AWS CLI v2 and Git:

```sh
python3 scripts/deploy-sprint4.py
```

The helper fetches `origin/main`, archives that commit, renders the user-data source into the template and validates it. On first deployment it creates the private bucket and ALB before starting instances, uploads the release, then sets min/desired to 2. Later deployments update the launch template and use a rolling replacement. It reuses the Sprint 1 network, security groups, DynamoDB tables and instance profile. It adds private release download and SSM agent channel permissions to the existing role. The live outputs are saved locally after CloudFormation completes.

### Verification and demonstration

```sh
npm test
node --env-file-if-exists=.env scripts/verify-sprint4-app.js
python3 scripts/verify-sprint4-infrastructure.py
```

The application verifier calls the public ALB for catalog, detail, availability, concurrent booking, usage and history checks. It uses a uniquely named temporary instrument and a deliberately seeded past reservation, then removes its own fixtures. Add `--browser` to keep those fixtures while manually demonstrating the printed detail URL, then press Enter to clean them up.

The infrastructure verifier operates only on the named LabReserve ASG. It verifies both AZs, service enablement and an actual reboot, applies bounded CPU load for at most seven minutes, and waits for real target-tracking scale-out. It then stops the load, terminates one test instance without reducing desired capacity, and explicitly stops the app on another. It verifies ALB routing and ASG replacement, then waits for natural scale-in to two. These are instance-level and application-level failure tests, not an AZ outage. Requests can fail briefly while an abruptly stopped application is still being detected by ALB health checks; the report retains any observed transient errors.

The verifiers produce `infra/sprint4-app-verification.json` and `infra/sprint4-infrastructure-verification.json`, including timestamped capacity samples, replacement instance IDs and HTTP outcomes. CPU target-tracking scale-in uses AWS-managed alarm evaluation and can take 15–25 minutes after load ends or replacement instances finish warming up. Do not run the disruptive infrastructure verifier during a live presentation.

### Running costs and cleanup

The two EC2 instances, their volumes, public IPv4 addresses and ALB remain running for the demo and incur AWS charges. Scaling tests temporarily increase capacity, bounded by max 4. Detailed monitoring and artifact storage also have AWS charges. Delete the application stack when the project is finished:

```sh
aws cloudformation delete-stack --stack-name labreserve-sprint4 --region us-east-1
```

This removes the application's ASG/instances, ALB, target group, launch template and added runtime policy. It leaves the Sprint 1 stack and DynamoDB data intact. The private artifact bucket is retained deliberately; review and remove its versions separately if no longer needed. Merely stopping EC2 instances will cause the ASG to replace them.

### Recorded Sprint 4 result (December 8, 2026)

The deployed application passed all 20 regression tests and the live ALB/browser checks. CPU load triggered natural scale-out from 2 to 4. After load stopped, the target-tracking policy scaled in from 4 to 3 to 2; the final two healthy instances were in separate AZs. No manual desired-capacity change was used to produce the scaling results.

A real reboot restarted the service. Instance termination caused automatic replacement and 52/52 monitored API requests succeeded. Explicitly stopping the app caused ELB-driven replacement; 88/90 requests succeeded, with two transient 502s during health-check detection, followed by recovery. These tests demonstrate recovery, without claiming zero failed requests or an AZ outage.

See [screenshots and demo guide](docs/evidence/sprint4/demo-guide.txt), the [infrastructure verification](infra/sprint4-infrastructure-verification.json), [CloudWatch evidence](infra/sprint4-cloudwatch-verification.json) and [application verification](infra/sprint4-app-verification.json). The current application source release is pinned in the deployment manifest; merging these infrastructure files does not by itself replace the deployed application release.

AWS describes [conservative target-tracking scale-in](https://docs.aws.amazon.com/autoscaling/ec2/userguide/as-scaling-target-tracking.html). The template uses the official [Ubuntu AMI parameter](https://documentation.ubuntu.com/aws/aws-how-to/instances/build-cloudformation-templates/) for Ubuntu 24.04.
