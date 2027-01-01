/// PS5 工具二级页：手动配置的主机摘要、唤醒与三个具体工具入口。
///
/// 三级收纳的中间层；主机不再通过局域网扫描获取，由用户在主机配置弹层中填写
/// IP / 名称 / MAC，配置仅存手机本地。
library;

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../app/routes.dart';
import '../../models/ps5_tools.dart';
import '../../providers/downloaded_files_provider.dart';
import '../../providers/ps5_tools_provider.dart';
import '../../services/ps5_wake_service.dart';
import '../../theme/app_theme.dart';
import '../../utils/snackbar_extension.dart';
import '../../widgets/app_ui.dart';
import '../common/sub_page_widgets.dart';
import 'ps5_host_sheet.dart';
import 'ps5_port_sheet.dart';

/// PS5 工具二级页面。
class Ps5ToolsScreen extends ConsumerStatefulWidget {
  const Ps5ToolsScreen({super.key});

  @override
  ConsumerState<Ps5ToolsScreen> createState() => _Ps5ToolsScreenState();
}

class _Ps5ToolsScreenState extends ConsumerState<Ps5ToolsScreen> {
  bool _waking = false;

  Future<void> _editHost(Ps5ToolsConfig config, {String? error}) async {
    final input = await showPs5HostSheet(
      context,
      ip: config.selectedHostIp,
      name: config.selectedHostName,
      mac: config.selectedHostMac,
      error: error,
    );
    if (input == null) return;
    await ref
        .read(ps5ToolsConfigProvider.notifier)
        .saveHost(ip: input.ip, name: input.name, mac: input.mac);
    if (ref.read(ps5LocalServerProvider).running) {
      await ref.read(ps5LocalServerProvider.notifier).restart();
    }
  }

  Future<void> _wake(Ps5ToolsConfig config) async {
    if (_waking) return;
    if (!config.hasHost) {
      await _editHost(config, error: '请先填写 PS5 主机 IP');
      return;
    }
    setState(() => _waking = true);
    try {
      final outcome = await Ps5WakeService.wake(
        hostIp: config.selectedHostIp,
        macAddress: config.selectedHostMac,
      );
      if (outcome.resolved) {
        // ARP 解析成功则回写 MAC，后续唤醒无需重复解析。
        await ref
            .read(ps5ToolsConfigProvider.notifier)
            .saveHost(
              ip: config.selectedHostIp,
              name: config.selectedHostName,
              mac: outcome.macAddress,
            );
      }
      if (!mounted) return;
      context.showSuccessSnackBar(
        outcome.resolved
            ? '已发送唤醒封包（自动解析 MAC ${outcome.macAddress}）'
            : '已发送唤醒封包',
      );
    } on Ps5MacUnresolvedException catch (error) {
      if (!mounted) return;
      setState(() => _waking = false);
      await _editHost(config, error: error.message);
      return;
    } catch (error) {
      if (mounted) context.showErrorSnackBar('唤醒失败：$error');
    } finally {
      if (mounted) setState(() => _waking = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    final config =
        ref.watch(ps5ToolsConfigProvider).valueOrNull ?? const Ps5ToolsConfig();
    final downloads =
        ref.watch(downloadedFilesProvider).valueOrNull ?? const [];
    final cache = ref.watch(ps5CacheProvider).valueOrNull;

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
            _HostCard(config: config, onTap: () => _editHost(config)),
            const SizedBox(height: AppSpacing.md),
            PrimaryButton(
              label: config.hasHost ? '唤醒 PS5' : '配置主机并唤醒',
              icon: Icons.power_settings_new_rounded,
              expand: true,
              busy: _waking,
              onPressed: _waking ? null : () => _wake(config),
            ),
            const SizedBox(height: AppSpacing.lg),
            const SectionHeading(title: '管理入口'),
            ActionTile(
              icon: Icons.dashboard_customize_rounded,
              color: palette.violet,
              title: 'Web 管理面板',
              subtitle: '探测常用面板 · 自定义入口',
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
                if (next == null) return;
                await ref.read(ps5ToolsConfigProvider.notifier).save(next);
                if (ref.read(ps5LocalServerProvider).running &&
                    next.localPort != config.localPort) {
                  try {
                    await ref.read(ps5LocalServerProvider.notifier).restart();
                  } catch (error) {
                    if (context.mounted) {
                      context.showErrorSnackBar('服务重启失败：$error');
                    }
                  }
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
  const _HostCard({required this.config, required this.onTap});

  final Ps5ToolsConfig config;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    final subtitle = !config.hasHost
        ? '未配置主机'
        : config.selectedHostMac.isEmpty
        ? config.selectedHostIp
        : '${config.selectedHostIp} · ${config.selectedHostMac}';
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
                  config.hasHost && config.selectedHostName.isNotEmpty
                      ? config.selectedHostName
                      : (config.hasHost ? 'PS5 主机' : '选择 PS5 主机'),
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: AppText.cardTitle.copyWith(color: palette.textPrimary),
                ),
                const SizedBox(height: 4),
                Text(
                  subtitle,
                  maxLines: 2,
                  overflow: TextOverflow.ellipsis,
                  style: AppText.meta.copyWith(
                    color: config.hasHost ? palette.brand : palette.textMuted,
                  ),
                ),
              ],
            ),
          ),
          const SizedBox(width: AppSpacing.sm),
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
