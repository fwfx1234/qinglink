/// PS5 扫描本地主机页：UDP 9302 广播发现 + 常用面板端口探测与选择。
///
/// 主机只能来自扫描结果，不提供手输 IP 表单；选中后写回本地配置并返回。
library;

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../models/ps5_tools.dart';
import '../../providers/ps5_tools_provider.dart';
import '../../services/ps5_port_catalog.dart';
import '../../theme/app_theme.dart';
import '../../utils/snackbar_extension.dart';
import '../../widgets/app_ui.dart';
import '../common/sub_page_widgets.dart';

/// 扫描本地主机页面。
class Ps5ScanScreen extends ConsumerWidget {
  const Ps5ScanScreen({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final palette = context.palette;
    final scan = ref.watch(ps5ScanProvider);
    final config =
        ref.watch(ps5ToolsConfigProvider).valueOrNull ?? const Ps5ToolsConfig();

    return Scaffold(
      backgroundColor: palette.background,
      body: SafeArea(
        bottom: false,
        child: ListView(
          padding: const EdgeInsets.fromLTRB(
            AppMetrics.pagePadding,
            0,
            AppMetrics.pagePadding,
            AppSpacing.xxl,
          ),
          children: [
            const SubTopBar(title: '扫描本地主机'),
            StatusStrip(
              busy: scan.scanning,
              online: scan.hosts.isNotEmpty,
              title: scan.scanning
                  ? (scan.stage.isEmpty ? '正在扫描…' : scan.stage)
                  : '扫描完成 · 发现 ${scan.hosts.length} 台 PS5',
              subtitle: 'UDP 9302 · 常用工具端口与自定义端口',
              action: SecondaryButton(
                label: '扫描',
                icon: Icons.refresh_rounded,
                height: 44,
                onPressed: scan.scanning
                    ? null
                    : () => ref.read(ps5ScanProvider.notifier).scan(),
              ),
            ),
            const SizedBox(height: AppSpacing.lg),
            const SectionHeading(title: '局域网主机'),
            if (scan.hosts.isEmpty && !scan.scanning)
              EmptyState(
                icon: Icons.radar_rounded,
                title: '未发现主机',
                action: SecondaryButton(
                  label: '重新扫描',
                  icon: Icons.refresh_rounded,
                  onPressed: () => ref.read(ps5ScanProvider.notifier).scan(),
                ),
              )
            else
              for (final host in scan.hosts) ...[
                _HostTile(
                  host: host,
                  config: config,
                  onSelect: () async {
                    await ref
                        .read(ps5ToolsConfigProvider.notifier)
                        .selectHost(host);
                    if (context.mounted) {
                      context.showSuccessSnackBar('已选择 ${host.displayName}');
                      Navigator.of(context).pop();
                    }
                  },
                ),
                const SizedBox(height: AppSpacing.md),
              ],
            const SizedBox(height: AppSpacing.md),
            PrimaryButton(
              label: '重新扫描',
              icon: Icons.radar_rounded,
              expand: true,
              busy: scan.scanning,
              onPressed: scan.scanning
                  ? null
                  : () => ref.read(ps5ScanProvider.notifier).scan(),
            ),
          ],
        ),
      ),
    );
  }
}

class _HostTile extends StatelessWidget {
  const _HostTile({
    required this.host,
    required this.config,
    required this.onSelect,
  });

  final Ps5Host host;
  final Ps5ToolsConfig config;
  final VoidCallback onSelect;

  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    final selected = config.selectedHostIp == host.ip;
    return AppCard(
      padding: const EdgeInsets.all(AppMetrics.cardPadding),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            children: [
              TileIcon(
                icon: Icons.gamepad_rounded,
                color: host.ready ? palette.brand : palette.warn,
                size: 42,
                iconSize: 20,
              ),
              const SizedBox(width: AppSpacing.md),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Row(
                      children: [
                        Flexible(
                          child: Text(
                            host.displayName,
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: AppText.rowTitle.copyWith(
                              color: palette.textPrimary,
                            ),
                          ),
                        ),
                        const SizedBox(width: AppSpacing.sm),
                        StatusTag(
                          host.statusLabel,
                          color: host.ready ? palette.brand : palette.warn,
                        ),
                      ],
                    ),
                    const SizedBox(height: 3),
                    Text(
                      host.ip,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: AppText.meta.copyWith(
                        color: selected ? palette.brand : palette.textMuted,
                      ),
                    ),
                  ],
                ),
              ),
            ],
          ),
          if (host.onlinePorts.isNotEmpty) ...[
            const SizedBox(height: AppSpacing.md),
            Wrap(
              spacing: AppSpacing.sm,
              runSpacing: AppSpacing.sm,
              children: [
                for (final port in host.onlinePorts)
                  StatusTag(
                    '$port ${ps5PanelName(port, config)}',
                    color: palette.info,
                  ),
              ],
            ),
          ],
          const SizedBox(height: AppSpacing.md),
          selected
              ? SecondaryButton(
                  label: '✓ 已选择',
                  height: 44,
                  expand: true,
                  onPressed: null,
                )
              : PrimaryButton(
                  label: '选择',
                  height: 44,
                  expand: true,
                  onPressed: onSelect,
                ),
        ],
      ),
    );
  }
}
