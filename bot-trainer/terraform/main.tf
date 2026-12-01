terraform {
  required_version = ">= 1.0"
  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6"
    }
  }
}

provider "aws" {
  region  = var.aws_region
  profile = var.aws_profile
  default_tags {
    tags = {
      Project   = "poker-bot-trainer"
      ManagedBy = "terraform"
    }
  }
}

data "aws_caller_identity" "current" {}
data "aws_vpc" "default" { default = true }

data "aws_ami" "dlami" {
  most_recent = true
  owners      = ["amazon"]
  filter {
    name   = "name"
    values = ["Deep Learning Base OSS Nvidia Driver GPU AMI (Ubuntu 24.04)*"]
  }
  filter {
    name   = "architecture"
    values = ["x86_64"]
  }
  filter {
    name   = "state"
    values = ["available"]
  }
}

resource "aws_s3_bucket" "checkpoints" {
  bucket        = "poker-bot-trainer-${data.aws_caller_identity.current.account_id}-${var.aws_region}"
  force_destroy = var.allow_bucket_destroy
}

resource "aws_s3_bucket_public_access_block" "checkpoints" {
  bucket                  = aws_s3_bucket.checkpoints.id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_s3_bucket_server_side_encryption_configuration" "checkpoints" {
  bucket = aws_s3_bucket.checkpoints.id
  rule {
    apply_server_side_encryption_by_default { sse_algorithm = "AES256" }
  }
}

resource "aws_s3_bucket_lifecycle_configuration" "checkpoints" {
  bucket = aws_s3_bucket.checkpoints.id
  rule {
    id     = "abort-incomplete-multipart"
    status = "Enabled"
    abort_incomplete_multipart_upload { days_after_initiation = 1 }
  }
}

resource "aws_budgets_budget" "trainer" {
  name         = "poker-bot-trainer-monthly"
  budget_type  = "COST"
  limit_amount = tostring(var.monthly_budget_usd)
  limit_unit   = "USD"
  time_unit    = "MONTHLY"
  dynamic "notification" {
    for_each = [
      { threshold = 50, type = "ACTUAL" },
      { threshold = 80, type = "ACTUAL" },
      { threshold = 100, type = "ACTUAL" },
      { threshold = 100, type = "FORECASTED" },
    ]
    content {
      comparison_operator        = "GREATER_THAN"
      threshold                  = notification.value.threshold
      threshold_type             = "PERCENTAGE"
      notification_type          = notification.value.type
      subscriber_email_addresses = [var.budget_notification_email]
    }
  }
}

resource "aws_iam_role" "trainer" {
  name = "poker-bot-trainer-ec2"
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Service = "ec2.amazonaws.com" }
      Action    = "sts:AssumeRole"
    }]
  })
}

resource "aws_iam_instance_profile" "trainer" {
  name = "poker-bot-trainer-ec2"
  role = aws_iam_role.trainer.name
}

resource "aws_iam_role_policy_attachment" "trainer_ssm" {
  role       = aws_iam_role.trainer.name
  policy_arn = "arn:aws:iam::aws:policy/AmazonSSMManagedInstanceCore"
}

resource "aws_iam_role_policy" "trainer_s3" {
  name = "checkpoints-s3"
  role = aws_iam_role.trainer.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      { Effect = "Allow", Action = ["s3:ListBucket"], Resource = aws_s3_bucket.checkpoints.arn },
      { Effect = "Allow", Action = ["s3:GetObject", "s3:PutObject", "s3:DeleteObject"], Resource = "${aws_s3_bucket.checkpoints.arn}/*" },
    ]
  })
}

resource "aws_security_group" "trainer" {
  name        = "poker-bot-trainer-sg"
  description = "Ephemeral GPU trainer security group"
  vpc_id      = data.aws_vpc.default.id
  dynamic "ingress" {
    for_each = length(var.allowed_ssh_cidrs) > 0 ? [1] : []
    content {
      from_port   = 22
      to_port     = 22
      protocol    = "tcp"
      cidr_blocks = var.allowed_ssh_cidrs
    }
  }
  egress {
    from_port        = 0
    to_port          = 0
    protocol         = "-1"
    cidr_blocks      = ["0.0.0.0/0"]
    ipv6_cidr_blocks = ["::/0"]
  }
}

resource "aws_instance" "trainer" {
  count                                = var.instance_enabled ? 1 : 0
  ami                                  = data.aws_ami.dlami.id
  instance_type                        = var.instance_type
  availability_zone                    = var.availability_zone
  iam_instance_profile                 = aws_iam_instance_profile.trainer.name
  key_name                             = var.ssh_key_name
  vpc_security_group_ids               = [aws_security_group.trainer.id]
  instance_initiated_shutdown_behavior = "terminate"
  dynamic "instance_market_options" {
    for_each = var.use_spot ? [1] : []
    content {
      market_type = "spot"
      spot_options {
        max_price                      = var.spot_max_price
        spot_instance_type             = "one-time"
        instance_interruption_behavior = "terminate"
      }
    }
  }
  metadata_options {
    http_endpoint = "enabled"
    http_tokens   = "required"
  }
  root_block_device {
    volume_size           = var.root_volume_gb
    volume_type           = "gp3"
    encrypted             = true
    delete_on_termination = true
  }
  user_data = templatefile("${path.module}/user-data.sh.tftpl", {
    bucket_name      = aws_s3_bucket.checkpoints.bucket
    run_id           = var.run_id
    save_state_every = var.save_state_every
    auto_terminate   = var.auto_terminate ? "true" : "false"
    max_runtime_sec  = var.max_runtime_hours * 3600 - 180
    run_worker_b64   = base64encode(file("${path.module}/run-worker.sh"))
    spot_watcher_b64 = base64encode(file("${path.module}/spot-watcher.sh"))
  })
  user_data_replace_on_change = true
  tags                        = { Name = "poker-bot-trainer" }
}
