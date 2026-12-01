/// 「从手机上传图片」区块。
///
/// 手机看不到 PC 的文件系统，但用户往往希望直接用手里的图（游戏封面、自己做的
/// 图标）换掉扫描出来的那一张。这里负责入口、选中图片的本地预览，以及"使用 /
/// 重选"两个动作；编码与上传由宿主完成。
library;

import 'dart:convert';
import 'dart:typed_data';

import 'package:flutter/material.dart';

import '../theme/app_theme.dart';
import 'app_ui.dart';

/// 手机相册图标的选图区块。
class IconPickerUploadSection extends StatelessWidget {
  const IconPickerUploadSection({
    super.key,
    required this.payloadBase64,
    required this.busy,
    required this.onPick,
    required this.onApply,
  });

  /// 已选好但还没上传的图标载荷；为空时只显示入口按钮。
  final String? payloadBase64;

  /// 宿主的忙碌标志：上传期间禁用按钮。
  final bool busy;

  /// 打开相册选图（重选也走它）。
  final VoidCallback onPick;

  /// 把选中的图片上传成图标。
  final VoidCallback onApply;

  @override
  Widget build(BuildContext context) {
    final payload = payloadBase64;
    if (payload == null) {
      return Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          SecondaryButton(
            label: '从手机相册选一张图',
            icon: Icons.add_photo_alternate_outlined,
            expand: true,
            onPressed: busy ? null : onPick,
          ),
          const SizedBox(height: 6),
          Text(
            '图片会先压到 256 像素再上传，PC 端存成 128×128 的图标；不依赖 PC 上的任何文件。',
            style: AppText.meta.copyWith(color: context.palette.textSubtle),
          ),
        ],
      );
    }
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        AppCard(
          padding: const EdgeInsets.all(12),
          child: Row(
            children: [
              _UploadPreview(payload: payload),
              const SizedBox(width: 12),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Text(
                      '手机相册图片',
                      style: AppText.cardTitle.copyWith(
                        color: context.palette.textPrimary,
                      ),
                    ),
                    const SizedBox(height: 3),
                    Text(
                      '${_approxKb(payload)}，尚未上传',
                      style: AppText.meta.copyWith(
                        color: context.palette.textSubtle,
                      ),
                    ),
                  ],
                ),
              ),
            ],
          ),
        ),
        const SizedBox(height: 8),
        Row(
          children: [
            Expanded(
              child: SecondaryButton(
                label: '重新选择',
                icon: Icons.refresh_rounded,
                onPressed: busy ? null : onPick,
              ),
            ),
            const SizedBox(width: 8),
            Expanded(
              child: PrimaryButton(
                label: '上传并设为图标',
                icon: Icons.cloud_upload_outlined,
                busy: busy,
                onPressed: busy ? null : onApply,
              ),
            ),
          ],
        ),
      ],
    );
  }

  /// 载荷体积：用户据此判断"这张图是不是太重了"，base64 长度按 3/4 折算。
  static String _approxKb(String payload) {
    final bytes = payload.length * 3 ~/ 4;
    if (bytes >= 1024) return '约 ${(bytes / 1024).round()} KB';
    return '$bytes B';
  }
}

/// 选中图片的本地预览；解码失败时不占位而是提示重选。
class _UploadPreview extends StatelessWidget {
  const _UploadPreview({required this.payload});

  final String payload;

  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    final bytes = _tryDecode(payload);
    if (bytes == null) {
      return SizedBox(
        width: 56,
        height: 56,
        child: Icon(Icons.broken_image_outlined, color: palette.textSubtle),
      );
    }
    return Image.memory(
      bytes,
      width: 56,
      height: 56,
      fit: BoxFit.contain,
      gaplessPlayback: true,
      errorBuilder: (_, _, _) =>
          Icon(Icons.broken_image_outlined, color: palette.textSubtle),
    );
  }

  static Uint8List? _tryDecode(String payload) {
    try {
      return base64Decode(payload);
    } catch (_) {
      return null;
    }
  }
}
