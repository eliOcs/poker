# AWS Spot GPU Training Infrastructure

Ephemeral NVIDIA GPU EC2 training stack with durable S3 checkpoint storage and
automated cost protection.

## Design

- **Disposable compute, durable S3 storage.** Setting `instance_enabled = false`
  tears down GPU compute to `$0/hr` while preserving checkpoints in S3.
  `instance_initiated_shutdown_behavior = "terminate"` ensures powering off the
  instance stops compute and root EBS charges immediately.
- **Layered budget protection.** Monthly AWS Budgets alerts monitor account
  spend, while a local systemd timer armed at the very start of boot enforces a
  real-time wall-clock runtime cap so a forgotten, hung, or failed-bootstrap
  GPU terminates automatically.
- **No open inbound ports by default.** Connect with AWS SSM Session Manager
  (`terraform output -raw ssm_command`), or opt in to SSH via
  `allowed_ssh_cidrs` and `ssh_key_name`.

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

Run all commands from the repository root:

```bash
cp bot-trainer/terraform/terraform.tfvars.example bot-trainer/terraform/terraform.tfvars
# Edit terraform.tfvars to set budget_notification_email
terraform -chdir=bot-trainer/terraform init
terraform -chdir=bot-trainer/terraform apply

# Upload local trainer code to S3
BUCKET=$(terraform -chdir=bot-trainer/terraform output -raw bucket_name)
tar -czf /tmp/bot-trainer.tar.gz --exclude='__pycache__' --exclude='*.so' \
  bot-trainer/src bot-trainer/pyproject.toml bot-trainer/uv.lock src/backend/learn-ranges.json
aws --profile personal s3 cp /tmp/bot-trainer.tar.gz "s3://$BUCKET/code/bot-trainer.tar.gz"

# Connect via SSM, pull code + any saved state, train with auto-resume, and sync back to S3
$(terraform -chdir=bot-trainer/terraform output -raw ssm_command)
# On the GPU instance:
#   source /etc/deepcfr-trainer.env && mkdir -p "$WORK_DIR/repo" "$WORK_DIR/runs/v8"
#   aws s3 cp "s3://$BUCKET/code/bot-trainer.tar.gz" - | tar -xz -C "$WORK_DIR/repo"
#   aws s3 sync "s3://$BUCKET/runs/v8/" "$WORK_DIR/runs/v8/"
#   cd "$WORK_DIR/repo/bot-trainer" && uv sync --frozen --no-dev
#   .venv/bin/deepcfr train --iters 500 --out-dir "$WORK_DIR/runs/v8" --auto-resume --save-state-every 25
#   aws s3 sync "$WORK_DIR/runs/v8/" "s3://$BUCKET/runs/v8/"

# Stop GPU compute ($0/hr) while keeping S3 checkpoints
terraform -chdir=bot-trainer/terraform apply -var='instance_enabled=false'

# When completely done, download models, empty the S3 bucket, and destroy the stack
aws --profile personal s3 rm "s3://$BUCKET" --recursive
terraform -chdir=bot-trainer/terraform destroy
```
