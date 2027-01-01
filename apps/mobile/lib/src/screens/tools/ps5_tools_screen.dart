/// PS5 工具二级页：扫描到的主机摘要与四个具体工具入口。
///
/// 三级收纳的中间层；进入时自动扫描一次局域网主机，配置仅存手机本地。
library;

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../app/routes.dart';
import '../../models/ps5_tools.dart';
import '../../providers/downloaded_files_provider.dart';
import '../../providers/ps5_tools_provider.dart';
import '../../services/ps5_port_catalog.dart';
import '../../theme/app_theme.dart';
import '../../widgets/app_ui.dart';
import '../common/sub_page_widgets.dart';
import 'ps5_port_sheet.dart';

/// PS5 工具二级页面。
class Ps5ToolsScreen extends ConsumerStatefulWidget {
  const Ps5ToolsScreen({super.key});

  @override
  ConsumerState<Ps5ToolsScreen> createState() => _Ps5ToolsScreenState();
}

class _Ps5ToolsScreenState extends ConsumerState<Ps5ToolsScreen> {
  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted) ref.read(ps5ScanProvider.notifier).scan();
    });
  }

  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    final config =
        ref.watch(ps5ToolsConfigProvider).valueOrNull ?? const Ps5ToolsConfig();
    final scan = ref.watch(ps5ScanProvider);
    final downloads =
        ref.watch(downloadedFilesProvider).valueOrNull ?? const [];
    final cache = ref.watch(ps5CacheProvider).valueOrNull;
    final host = scan.hosts
        .where((item) => item.ip == config.selectedHostIp)
        .firstOrNull;
    final portText = host != null && host.onlinePorts.isNotEmpty
        ? host.onlinePorts.map((p) => ps5PanelName(p, config)).join(' · ')
        : '';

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
            const SubTopBar(title: 'PS5 工具'),
            const SizedBox(height: AppSpacing.sm),
            _HostCard(
              config: config,
              portText: portText,
              scanning: scan.scanning,
              onTap: () => context.push(AppRoutes.ps5Scan),
            ),
            const SizedBox(height: AppSpacing.lg),
            const SectionHeading(title: '管理入口'),
            ActionTile(
              icon: Icons.radar_rounded,
              color: palette.info,
              title: '扫描本地主机',
              subtitle: scan.hosts.isEmpty
                  ? '发现局域网 PS5 主机'
                  : '发现 ${scan.hosts.length} 台主机 · ${scan.stage}',
              onTap: () => context.push(AppRoutes.ps5Scan),
            ),
            const SizedBox(height: AppSpacing.md),
            ActionTile(
              icon: Icons.dashboard_customize_rounded,
              color: palette.violet,
              title: 'Web 管理面板',
              subtitle: '扫描到的常用面板 · 自定义入口',
              onTap: () => context.push(AppRoutes.ps5Panels),
            ),
            const SizedBox(height: AppSpacing.md),
            ActionTile(
              icon: Icons.send_rounded,
              color: palette.brandDeep,
              title: '发送 payload',
              subtitle: downloads.isEmpty
                  ? '已下载或手机文件 → elfldr'
                  : '已下载 ${downloads.length} 个文件 → elfldr',
              onTap: () => context.push(AppRoutes.ps5Send),
            ),
            const SizedBox(height: AppSpacing.md),
            ActionTile(
              icon: Icons.wifi_tethering_rounded,
              color: palette.warn,
              title: '离线破解网页（14.00）',
              subtitle: cache == null
                  ? '缓存 ElNino 静态站'
                  : '已缓存 ${cache.fileCount} 个文件，可启动本机服务',
              onTap: () => context.push(AppRoutes.ps5Exploit),
            ),
            const SizedBox(height: AppSpacing.xl),
            SecondaryButton(
              label: '端口配置',
              icon: Icons.tune_rounded,
              expand: true,
              onPressed: () async {
                final next = await showPs5PortSheet(context, config);
                if (next != null) {
                  await ref.read(ps5ToolsConfigProvider.notifier).save(next);
                }
              },
            ),
          ],
        ),
      ),
    );
  }
}

class _HostCard extends StatelessWidget {
  const _HostCard({
    required this.config,
    required this.portText,
    required this.scanning,
    required this.onTap,
  });

  final Ps5ToolsConfig config;
  final String portText;
  final bool scanning;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    return AppCard(
      radius: AppRadius.lg,
      onTap: onTap,
      padding: const EdgeInsets.all(AppMetrics.cardPadding),
      child: Row(
        children: [
          TileIcon(
            icon: Icons.gamepad_rounded,
            color: palette.brand,
            size: 44,
            iconSize: 22,
          ),
          const SizedBox(width: AppSpacing.md),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              mainAxisSize: MainAxisSize.min,
              children: [
                Text(
                  config.hasHost ? config.selectedHostName : 'PS5 主机',
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: AppText.cardTitle.copyWith(color: palette.textPrimary),
                ),
                const SizedBox(height: 4),
                Text(
                  config.hasHost ? config.selectedHostIp : '未发现主机',
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: AppText.meta.copyWith(
                    color: config.hasHost ? palette.brand : palette.textMuted,
                  ),
                ),
                if (config.hasHost) ...[
                  const SizedBox(height: 2),
                  Text(
                    portText,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: AppText.tiny.copyWith(color: palette.textSubtle),
                  ),
                ],
              ],
            ),
          ),
          if (scanning)
            SizedBox(
              width: 18,
              height: 18,
              child: CircularProgressIndicator(
                strokeWidth: 2,
                color: palette.brand,
              ),
            )
          else
            Icon(
              Icons.chevron_right_rounded,
              size: 20,
              color: palette.textSubtle,
            ),
        ],
      ),
    );
  }
}
