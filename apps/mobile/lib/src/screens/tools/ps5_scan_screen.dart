/// PS5 扫描本地主机页：UDP 9302 广播、ARP 邻居单播与同网段端口兜底。
///
/// 主机只能来自扫描结果，不提供手输 IP / 名称 / MAC 表单；选中后写回本地配置并返回。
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
class Ps5ScanScreen extends ConsumerStatefulWidget {
  const Ps5ScanScreen({super.key});

  @override
  ConsumerState<Ps5ScanScreen> createState() => _Ps5ScanScreenState();
}

class _Ps5ScanScreenState extends ConsumerState<Ps5ScanScreen> {
  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted) ref.read(ps5ScanProvider.notifier).scan();
    });
  }

  Future<void> _select(Ps5Host host) async {
    final config =
        ref.read(ps5ToolsConfigProvider).valueOrNull ?? const Ps5ToolsConfig();
    await ref.read(ps5ToolsConfigProvider.notifier).selectHost(host);
    if (ref.read(ps5LocalServerProvider).running &&
        config.selectedHostIp != host.ip) {
      await ref.read(ps5LocalServerProvider.notifier).restart();
    }
    if (!mounted) return;
    context.showSuccessSnackBar('已选择 ${host.displayName}');
    Navigator.of(context).pop();
  }

  @override
  Widget build(BuildContext context) {
    final scan = ref.watch(ps5ScanProvider);
    final config =
        ref.watch(ps5ToolsConfigProvider).valueOrNull ?? const Ps5ToolsConfig();

    return Scaffold(
      backgroundColor: context.palette.background,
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
            const SizedBox(height: AppSpacing.sm),
            StatusStrip(
              busy: scan.scanning,
              online: scan.hosts.isNotEmpty,
              title: scan.scanning
                  ? (scan.stage.isEmpty ? '正在扫描…' : scan.stage)
                  : (scan.stage == '扫描失败'
                        ? '扫描失败'
                        : '扫描完成 · 发现 ${scan.hosts.length} 台 PS5'),
              subtitle: 'UDP 9302 · ARP 邻居 · 同网段端口',
            ),
            const SizedBox(height: AppSpacing.lg),
            const SectionHeading(title: '局域网主机'),
            if (scan.hosts.isEmpty && !scan.scanning)
              EmptyState(
                icon: Icons.radar_rounded,
                title: scan.stage == '扫描失败' ? '扫描失败' : '未发现主机',
              )
            else
              for (final host in scan.hosts) ...[
                _HostTile(
                  host: host,
                  config: config,
                  onSelect: () => _select(host),
                ),
                const SizedBox(height: AppSpacing.md),
              ],
            const SizedBox(height: AppSpacing.lg),
            PrimaryButton(
              label: '重新扫描',
              icon: Icons.refresh_rounded,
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
    final detail = host.mac.isEmpty ? host.ip : '${host.ip} · ${host.mac}';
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
                      detail,
                      maxLines: 2,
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
