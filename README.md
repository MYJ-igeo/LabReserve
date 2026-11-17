# LabReserve

LabReserve is a web application for booking shared laboratory instruments and recording actual usage. Sprint 1 establishes the Express project, DynamoDB model and sample data, and the AWS network and instance permissions.

## Run locally

Use Node.js 22 or newer. Configure an AWS CLI profile for the project account if you want to run the database commands.

```sh
npm ci
cp .env.example .env
npm start
```

Open http://localhost:3000. Express serves HTML, JavaScript, and CSS from `public/`. API routes are mounted at `/api`. The current API root returns project status. Instrument and booking routes are planned for Sprint 2.

```sh
npm run seed
npm run db:check
```

The seed command adds six sample instruments. It skips existing instrument IDs so a retry preserves any later changes. The check command reads both table statuses and the sample instrument catalog.

## Project structure

```text
public/       Browser pages and assets
routes/       Express API routes
db/           DynamoDB client and sample instruments
scripts/      Seed and database verification commands
infra/        AWS infrastructure definition and verification record
server.js     Express entry point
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

Review the deploy command with the team before changing shared cloud resources. Collaborators use pull requests and review each other's changes. Keep local environment files and AWS credentials out of Git.

## Next sprint

Implement instrument listing and details, the instrument list page, date availability, and conditional booking creation. ALB, launch template, Auto Scaling, and complete booking pages follow in later tickets.
