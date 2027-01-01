/// 启动结论的统一提示：按语义级别映射到顶部轻提示。
library;

import 'package:flutter/material.dart';

import '../providers/launch_feedback.dart';
import '../utils/snackbar_extension.dart';

/// 按启动结果弹出统一轻提示：成功、警告、失败与普通信息各自对应语义色。
void showLaunchOutcome(BuildContext context, LaunchOutcome outcome) {
  switch (outcome.tone) {
    case LaunchTone.success:
      context.showSuccessSnackBar(outcome.message);
    case LaunchTone.warning:
      context.showWarningSnackBar(outcome.message);
    case LaunchTone.error:
      context.showErrorSnackBar(outcome.message);
    case LaunchTone.info:
      context.showInfoSnackBar(outcome.message);
  }
}
