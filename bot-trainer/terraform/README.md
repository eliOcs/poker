# AWS Spot GPU Training Infrastructure

Ephemeral NVIDIA GPU EC2 training stack with durable S3 checkpoint storage,
automated Spot interruption recovery, and a runtime cap.

## Design

- **Disposable compute, durable S3 storage.** `deepcfr-train.service` syncs
  `train_state.pt` (networks, full reservoir buffers, RNG, and iteration state)
  to S3 periodically and on graceful stop. On clean completion, the worker
  exports `latest.pt` to `<run-id>.dcp`, syncs to S3, and powers off when
  `auto_terminate` is enabled. Setting `instance_enabled = false` tears down
  GPU compute to `$0/hr` while preserving full resumability across restarts,
  AZ changes, or Spot/On-Demand switches.
- **2-minute Spot interruption drain.** `deepcfr-spot-watcher.service` polls
  IMDSv2 for Spot notices and stops `deepcfr-train.service`, letting
  `deepcfr train` finish its active iteration and upload `train_state.pt` to S3
  before termination.
- **Runtime cap.** A local systemd timer armed at the very start of boot
  enforces a wall-clock runtime cap, flushing state to S3 and terminating the
  instance on shutdown. Spend alerts come from the account-wide AWS budget,
  which this stack does not manage.
- **No open inbound ports by default.** Access uses AWS SSM Session Manager;
  SSH can be opted in via `allowed_ssh_cidrs` and `ssh_key_name`.

## Prerequisites

New AWS accounts start with a `0` vCPU quota for `G` and `VT` instances. Request
`16` vCPUs in your target region (default `eu-central-1`, using your configured
`aws_profile`) before launching a `4xlarge` GPU:

```bash
aws --profile <aws-profile> service-quotas request-service-quota-increase \
  --region eu-central-1 --service-code ec2 --quota-code L-3819A6DF --desired-value 16  # Spot G/VT
aws --profile <aws-profile> service-quotas request-service-quota-increase \
  --region eu-central-1 --service-code ec2 --quota-code L-DB2E81BA --desired-value 16  # On-Demand G/VT
```

## Quick Start

Run from the repository root:

```bash
cp bot-trainer/terraform/terraform.tfvars.example bot-trainer/terraform/terraform.tfvars
# Edit terraform.tfvars to override instance type, Spot, profile, or runtime cap
./bot-trainer/terraform/train-aws.sh init

# Start a resumable Spot GPU run (packs bot-trainer code + deepcfr train args to S3)
./bot-trainer/terraform/train-aws.sh start <run-id> -- --iters 500 --save-every 50

# Monitor, stop cleanly ($0/hr compute), resume after interruption, or download models
./bot-trainer/terraform/train-aws.sh status
./bot-trainer/terraform/train-aws.sh logs <run-id>
./bot-trainer/terraform/train-aws.sh stop
./bot-trainer/terraform/train-aws.sh resume <run-id>
./bot-trainer/terraform/train-aws.sh download <run-id>

# When finished with all runs, empty the S3 bucket and tear down everything
BUCKET=$(terraform -chdir=bot-trainer/terraform output -raw bucket_name)
aws --profile <aws-profile> s3 rm "s3://$BUCKET" --recursive
./bot-trainer/terraform/train-aws.sh destroy
```
