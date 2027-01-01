/// 检查频率与国内网络加速通道设置弹层。
library;

import 'package:flutter/material.dart';

import '../../models/release_watch.dart';
import '../../theme/app_theme.dart';
import '../../widgets/app_sheet.dart';
import '../../widgets/app_ui.dart';

/// 可选检查间隔（小时）。
const releaseWatchIntervals = <int>[1, 6, 12, 24];

/// 打开设置弹层；返回更新后的设置，取消返回 `null`。
///
/// 更新页复用本弹层时传 [showInterval: false]，只露出下载通道配置。
Future<ReleaseWatchSettings?> showReleaseWatchSettingsSheet(
  BuildContext context, {
  required ReleaseWatchSettings current,
  String title = '监控设置',
  String description = '自动检查频率与 GitHub 访问通道',
  bool showInterval = true,
}) {
  return showAppSheet<ReleaseWatchSettings>(
    context,
    builder: (_) => _ReleaseWatchSettingsSheet(
      initial: current,
      title: title,
      description: description,
      showInterval: showInterval,
    ),
  );
}

class _ReleaseWatchSettingsSheet extends StatefulWidget {
  const _ReleaseWatchSettingsSheet({
    required this.initial,
    required this.title,
    required this.description,
    required this.showInterval,
  });

  final ReleaseWatchSettings initial;
  final String title;
  final String description;
  final bool showInterval;

  @override
  State<_ReleaseWatchSettingsSheet> createState() =>
      _ReleaseWatchSettingsSheetState();
}

class _ReleaseWatchSettingsSheetState
    extends State<_ReleaseWatchSettingsSheet> {
  late int _interval = widget.initial.intervalHours;
  late ReleaseWatchChannel _channel = widget.initial.channel;
  late String _customPrefix = widget.initial.customPrefix;
  final _prefixController = TextEditingController();

  @override
  void initState() {
    super.initState();
    _prefixController.text = _customPrefix;
  }

  @override
  void dispose() {
    _prefixController.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    return AppSheetBody(
      scrollable: true,
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          SheetHeader(title: widget.title, description: widget.description),
          if (widget.showInterval) ...[
            Text(
              '自动检查间隔',
              style: AppText.cardTitle.copyWith(color: palette.textPrimary),
            ),
            const SizedBox(height: AppSpacing.sm),
            Wrap(
              spacing: AppSpacing.sm,
              children: [
                for (final hours in releaseWatchIntervals)
                  ChoiceChip(
                    label: Text('$hours 小时'),
                    selected: _interval == hours,
                    onSelected: (_) => setState(() => _interval = hours),
                  ),
              ],
            ),
            const SizedBox(height: AppSpacing.lg),
          ],
          Text(
            '网络访问通道',
            style: AppText.cardTitle.copyWith(color: palette.textPrimary),
          ),
          const SizedBox(height: AppSpacing.xs),
          for (final channel in ReleaseWatchChannel.values)
            _ChannelOption(
              channel: channel,
              selected: _channel == channel,
              onTap: () => setState(() => _channel = channel),
            ),
          if (_channel == ReleaseWatchChannel.custom) ...[
            const SizedBox(height: AppSpacing.sm),
            TextField(
              controller: _prefixController,
              keyboardType: TextInputType.url,
              onChanged: (value) => _customPrefix = value.trim(),
              decoration: const InputDecoration(
                hintText: 'https://gh-proxy.com/',
                prefixIcon: Icon(Icons.dns_outlined, size: 20),
              ),
            ),
            const SizedBox(height: AppSpacing.xs),
            Text(
              '填加速域名前缀，或直接填代理后的 api.github.com 地址',
              style: AppText.meta.copyWith(color: palette.textMuted),
            ),
          ],
          const SizedBox(height: AppSpacing.md),
          Text(
            '「国内加速代理」是默认通道，依次通过内置加速节点访问 GitHub API、Raw 与发布资产，'
            '失败时自动回退下一个节点与直连。版本更新监控、仓库文件下载、破解网页缓存、检查更新与 APK 下载共用这里的'
            '通道选择；Gitee 仅作为同版本加速镜像（版本号必须与 GitHub 主仓库一致才启用），'
            '不参与版本判定。下载按所选线路依次尝试并回退，校验清单与 APK 始终来自同一'
            '线路，下载后仍逐项核对哈希与签名。仅请求公开信息，不发送账号凭据。',
            style: AppText.meta.copyWith(color: palette.textSubtle),
          ),
          const SizedBox(height: AppSpacing.lg),
          PrimaryButton(
            label: '保存设置',
            icon: Icons.check_rounded,
            expand: true,
            onPressed: _save,
          ),
        ],
      ),
    );
  }

  void _save() {
    final prefix = _channel == ReleaseWatchChannel.custom ? _customPrefix : '';
    Navigator.of(context).pop(
      widget.initial.copyWith(
        intervalHours: widget.showInterval
            ? _interval
            : widget.initial.intervalHours,
        channel: _channel,
        customPrefix: prefix,
      ),
    );
  }
}

class _ChannelOption extends StatelessWidget {
  const _ChannelOption({
    required this.channel,
    required this.selected,
    required this.onTap,
  });

  final ReleaseWatchChannel channel;
  final bool selected;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    return SheetOption(
      title: channel.label,
      subtitle: switch (channel) {
        ReleaseWatchChannel.auto => '内置加速节点优先，失败回退备用节点与直连',
        ReleaseWatchChannel.direct => '仅访问 api.github.com',
        ReleaseWatchChannel.proxy => '内置加速节点（默认）',
        ReleaseWatchChannel.atom => 'releases.atom 订阅源',
        ReleaseWatchChannel.custom => '自建反代或自有加速域名',
      },
      trailing: Icon(
        selected
            ? Icons.radio_button_checked_rounded
            : Icons.radio_button_unchecked_rounded,
        size: 20,
        color: selected ? palette.brand : palette.textSubtle,
      ),
      onTap: onTap,
    );
  }
}
