# AWS Spot GPU Training Infrastructure

Ephemeral NVIDIA GPU EC2 training stack with durable S3 checkpoint storage,
automated Spot interruption recovery, and a runtime cap.

## Design

- **Disposable compute, durable S3 storage.** `deepcfr-train.service` syncs
  `train_state.pt` (networks, full reservoir buffers, RNG, and iteration state)
  to S3 periodically and on graceful stop. Setting `instance_enabled = false`
  tears down GPU compute to `$0/hr` while preserving full resumability across
  restarts, AZ changes, or Spot/On-Demand switches.
- **2-minute Spot interruption drain.** `deepcfr-spot-watcher.service` polls
  IMDSv2 for Spot notices and stops `deepcfr-train.service`, letting
  `deepcfr train` finish its active iteration and upload `train_state.pt` to S3
  before termination.
- **Runtime cap.** A local systemd timer armed at the very start of boot
  enforces a wall-clock runtime cap, flushing state to S3 and terminating the
  instance (`instance_initiated_shutdown_behavior = "terminate"`). Spend alerts
  come from the account-wide AWS budget, which this stack does not manage.
- **No open inbound ports by default.** Access uses AWS SSM Session Manager;
  SSH can be opted in via `allowed_ssh_cidrs` and `ssh_key_name`.

## Prerequisites

New AWS accounts start with a `0` vCPU quota for `G` and `VT` instances. Request
`16` vCPUs in `eu-central-1` before launching a `4xlarge` GPU:

```bash
aws --profile personal service-quotas request-service-quota-increase \
  --region eu-central-1 --service-code ec2 --quota-code L-3819A6DF --desired-value 16  # Spot G/VT
aws --profile personal service-quotas request-service-quota-increase \
  --region eu-central-1 --service-code ec2 --quota-code L-DB2E81BA --desired-value 16  # On-Demand G/VT
```

## Quick Start

Run from the repository root:

```bash
cp bot-trainer/terraform/terraform.tfvars.example bot-trainer/terraform/terraform.tfvars
# Edit terraform.tfvars to override instance type, Spot, or runtime cap
./bot-trainer/terraform/train-aws.sh init

# Start a resumable Spot GPU run (packs bot-trainer code + args to S3)
./bot-trainer/terraform/train-aws.sh start v8_768x8 -- \
  --iters 500 --traversals 42840 --traversal-batch 1024 \
  --hidden-dim 768 --num-blocks 8 --buf-cap 6000000 \
  --adv-steps 2500 --strat-steps 6000 --batch-size 4096 \
  --sizing-jitter-pct 30 --open-limp-pct 20 --turn-chance-branches 2 \
  --reservoir-strat v8 --adv-weight-power 2 --strat-weight-power 2 --save-every 50

# Monitor, stop cleanly ($0/hr compute), resume after interruption, or download models
./bot-trainer/terraform/train-aws.sh status
./bot-trainer/terraform/train-aws.sh logs v8_768x8
./bot-trainer/terraform/train-aws.sh stop
./bot-trainer/terraform/train-aws.sh resume v8_768x8
./bot-trainer/terraform/train-aws.sh download v8_768x8

# When finished with all runs, empty the S3 bucket and tear down everything
BUCKET=$(terraform -chdir=bot-trainer/terraform output -raw bucket_name)
aws --profile personal s3 rm "s3://$BUCKET" --recursive
./bot-trainer/terraform/train-aws.sh destroy
```
