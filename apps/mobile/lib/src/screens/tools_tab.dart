/// 工具面板（底部导航第 3 个 Tab）：本地与局域网工具的可扩展入口网格。
///
/// 后续新增工具只需在 [_toolEntries] 追加一项；所有能力均为本地或局域网功能，
/// 不依赖 PC 配对，不放进「设置」。
library;

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../app/routes.dart';
import '../providers/release_watch_provider.dart';
import '../theme/app_theme.dart';
import '../widgets/app_ui.dart';

/// 单个工具入口定义。
class _ToolEntry {
  const _ToolEntry({
    required this.title,
    required this.subtitle,
    required this.icon,
    required this.color,
    required this.route,
    this.badge = 0,
  });

  final String title;
  final String subtitle;
  final IconData icon;
  final Color color;
  final String route;
  final int badge;
}

/// 工具面板主页面。
class ToolsTab extends ConsumerWidget {
  const ToolsTab({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final unreadCount =
        ref.watch(releaseWatchProvider).valueOrNull?.unreadCount ?? 0;
    final entries = <_ToolEntry>[
      _ToolEntry(
        title: '版本更新监控',
        subtitle: 'GitHub 仓库新版本',
        icon: Icons.rss_feed_rounded,
        color: AppColors.violet,
        route: AppRoutes.releaseWatch,
        badge: unreadCount,
      ),
      _ToolEntry(
        title: '仓库与下载',
        subtitle: 'Release 文件存手机',
        icon: Icons.download_rounded,
        color: AppColors.primary,
        route: AppRoutes.repoDownloads,
      ),
      _ToolEntry(
        title: 'PS5 工具',
        subtitle: '主机 · 面板 · Payload',
        icon: Icons.gamepad_rounded,
        color: AppColors.info,
        route: AppRoutes.ps5Tools,
      ),
    ];

    return ListView(
      padding: const EdgeInsets.fromLTRB(
        AppMetrics.pagePadding,
        AppSpacing.md,
        AppMetrics.pagePadding,
        AppMetrics.tabBarInset,
      ),
      children: [
        GridView.builder(
          shrinkWrap: true,
          physics: const NeverScrollableScrollPhysics(),
          gridDelegate: const SliverGridDelegateWithFixedCrossAxisCount(
            crossAxisCount: 2,
            mainAxisSpacing: AppSpacing.md,
            crossAxisSpacing: AppSpacing.md,
            // 固定行高贴合内容（图标 + 标题 + 副标题与内边距），避免按宽高比
            // 撑出底部大块空白。
            mainAxisExtent: 124,
          ),
          itemCount: entries.length,
          itemBuilder: (context, index) => _ToolTile(
            entry: entries[index],
            onTap: () => context.push(entries[index].route),
          ),
        ),
      ],
    );
  }
}

class _ToolTile extends StatelessWidget {
  const _ToolTile({required this.entry, required this.onTap});

  final _ToolEntry entry;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    return AppCard(
      radius: AppRadius.lg,
      onTap: onTap,
      padding: const EdgeInsets.all(AppSpacing.md),
      child: Stack(
        children: [
          Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            mainAxisSize: MainAxisSize.min,
            children: [
              TileIcon(
                icon: entry.icon,
                color: entry.color,
                size: 42,
                radius: 11,
                iconSize: 20,
                alpha: 0.12,
              ),
              const SizedBox(height: AppSpacing.md),
              Text(
                entry.title,
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: AppText.rowTitle.copyWith(color: palette.textPrimary),
              ),
              const SizedBox(height: 3),
              Text(
                entry.subtitle,
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: AppText.meta.copyWith(color: palette.textMuted),
              ),
            ],
          ),
          if (entry.badge > 0)
            Positioned(
              top: 0,
              right: 0,
              child: Container(
                padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 2),
                decoration: BoxDecoration(
                  color: palette.brandTint,
                  borderRadius: BorderRadius.circular(AppRadius.pill),
                ),
                child: Text(
                  '${entry.badge}',
                  style: AppText.tiny.copyWith(color: palette.brand),
                ),
              ),
            ),
        ],
      ),
    );
  }
}
