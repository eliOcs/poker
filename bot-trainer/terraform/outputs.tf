output "aws_region" { value = var.aws_region }
output "aws_profile" { value = var.aws_profile }
output "bucket_name" { value = aws_s3_bucket.checkpoints.bucket }
output "instance_id" { value = var.instance_enabled ? aws_instance.trainer[0].id : null }
output "instance_public_ip" { value = var.instance_enabled ? aws_instance.trainer[0].public_ip : null }
output "ssm_command" { value = var.instance_enabled ? "aws --profile ${var.aws_profile} --region ${var.aws_region} ssm start-session --target ${aws_instance.trainer[0].id}" : null }
