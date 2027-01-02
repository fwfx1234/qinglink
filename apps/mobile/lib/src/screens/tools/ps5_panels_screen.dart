/// Web 管理面板页：只展示探测在线的内置常用面板与自定义入口。
///
/// 内置端口目录仅供探测，不展示未在线条目；打开走应用内 WebView
/// （可直接上传已下载 payload），复制地址走剪贴板。
library;

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../app/routes.dart';
import '../../models/ps5_tools.dart';
import '../../providers/ps5_tools_provider.dart';
import '../../services/ps5_port_catalog.dart';
import '../../services/ps5_port_probe.dart';
import '../../theme/app_theme.dart';
import '../../utils/snackbar_extension.dart';
import '../../widgets/app_sheet.dart';
import '../../widgets/app_ui.dart';
import '../common/sub_page_widgets.dart';

/// Web 管理面板页面。
class Ps5PanelsScreen extends ConsumerStatefulWidget {
  const Ps5PanelsScreen({super.key});

  @override
  ConsumerState<Ps5PanelsScreen> createState() => _Ps5PanelsScreenState();
}

class _Ps5PanelsScreenState extends ConsumerState<Ps5PanelsScreen> {
  bool _probing = false;
  String? _statusText;
  List<int>? _onlinePorts;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted) return;
      final config =
          ref.read(ps5ToolsConfigProvider).valueOrNull ??
          const Ps5ToolsConfig();
      if (config.hasHost) _probe();
    });
  }

  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    final config =
        ref.watch(ps5ToolsConfigProvider).valueOrNull ?? const Ps5ToolsConfig();
    final online = _onlinePorts ?? const <int>[];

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
            const SubTopBar(title: 'Web 管理面板'),
            StatusStrip(
              busy: _probing,
              online: online.isNotEmpty,
              title:
                  'PS5 · ${config.hasHost ? config.selectedHostIp : '未选择主机'}',
              subtitle: _statusText,
              action: SecondaryButton(
                label: '探测',
                height: 44,
                onPressed: !config.hasHost || _probing ? null : _probe,
              ),
            ),
            const SizedBox(height: AppSpacing.lg),
            SectionHeading(title: '发现的面板（${online.length}）'),
            if (online.isEmpty)
              EmptyState(
                icon: Icons.dashboard_customize_rounded,
                title: '未发现在线面板',
              )
            else
              for (final port in online) ...[
                _PanelCard(
                  title: ps5PanelName(port, config),
                  url:
                      'http://${config.selectedHostIp}:$port'
                      '${ps5PanelPath(port, config)}',
                  color: palette.info,
                  onOpen: () => _open(
                    ps5PanelName(port, config),
                    'http://${config.selectedHostIp}:$port'
                    '${ps5PanelPath(port, config)}',
                  ),
                ),
                const SizedBox(height: AppSpacing.md),
              ],
            const SizedBox(height: AppSpacing.sm),
            SecondaryButton(
              label: '管理自定义入口',
              icon: Icons.tune_rounded,
              expand: true,
              onPressed: _manageCustom,
            ),
          ],
        ),
      ),
    );
  }

  Future<void> _probe() async {
    final config =
        ref.read(ps5ToolsConfigProvider).valueOrNull ?? const Ps5ToolsConfig();
    setState(() {
      _probing = true;
      _statusText = null;
    });
    try {
      final ports = await Ps5PortProbe.onlinePorts(
        config.selectedHostIp,
        ps5ProbePorts(config),
      );
      if (mounted) {
        setState(() {
          _onlinePorts = ports;
          _statusText = ports.isEmpty ? '未发现在线面板' : '在线 ${ports.length} 个面板';
        });
      }
    } catch (_) {
      if (mounted) setState(() => _statusText = '探测失败');
    } finally {
      if (mounted) setState(() => _probing = false);
    }
  }

  Future<void> _manageCustom() async {
    await showAppSheet<void>(
      context,
      builder: (_) => const _CustomPanelSheet(),
    );
    if (mounted) setState(() => _onlinePorts = null);
  }

  void _open(String title, String url) {
    final query = Uri(
      queryParameters: {'title': title, 'url': url},
    ).toString();
    context.push('${AppRoutes.ps5PanelWeb}$query');
  }
}

class _PanelCard extends StatelessWidget {
  const _PanelCard({
    required this.title,
    required this.url,
    required this.color,
    required this.onOpen,
  });

  final String title;
  final String url;
  final Color color;
  final VoidCallback onOpen;

  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    return AppCard(
      padding: const EdgeInsets.all(AppMetrics.cardPadding),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            children: [
              TileIcon(icon: Icons.web_rounded, color: color, size: 40),
              const SizedBox(width: AppSpacing.md),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Text(
                      title,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: AppText.rowTitle.copyWith(
                        color: palette.textPrimary,
                      ),
                    ),
                    const SizedBox(height: 3),
                    Text(
                      url,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: AppText.meta.copyWith(color: palette.textMuted),
                    ),
                  ],
                ),
              ),
            ],
          ),
          const SizedBox(height: AppSpacing.md),
          Row(
            children: [
              Expanded(
                child: PrimaryButton(
                  label: '打开',
                  height: 44,
                  onPressed: onOpen,
                ),
              ),
              const SizedBox(width: AppSpacing.md),
              Expanded(
                child: SecondaryButton(
                  label: '复制地址',
                  height: 44,
                  onPressed: () => _copy(context, url),
                ),
              ),
            ],
          ),
        ],
      ),
    );
  }

  Future<void> _copy(BuildContext context, String url) async {
    await Clipboard.setData(ClipboardData(text: url));
    if (context.mounted) context.showSuccessSnackBar('已复制地址');
  }
}

/// 自定义面板入口管理弹层：添加/删除名称、端口与路径。
class _CustomPanelSheet extends ConsumerStatefulWidget {
  const _CustomPanelSheet();

  @override
  ConsumerState<_CustomPanelSheet> createState() => _CustomPanelSheetState();
}

class _CustomPanelSheetState extends ConsumerState<_CustomPanelSheet> {
  final _name = TextEditingController();
  final _port = TextEditingController(text: '9090');
  final _path = TextEditingController(text: '/');

  @override
  Widget build(BuildContext context) {
    final config =
        ref.watch(ps5ToolsConfigProvider).valueOrNull ?? const Ps5ToolsConfig();
    final notifier = ref.read(ps5ToolsConfigProvider.notifier);
    return AppSheetBody(
      scrollable: true,
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            children: [
              Expanded(child: Text('自定义入口', style: AppText.cardTitle)),
              IconBtn(
                icon: Icons.close_rounded,
                tooltip: '关闭',
                onPressed: () => Navigator.of(context).maybePop(),
              ),
            ],
          ),
          const SizedBox(height: AppSpacing.md),
          for (var i = 0; i < config.customPanels.length; i++) ...[
            Row(
              children: [
                Expanded(
                  child: Text(
                    '${config.customPanels[i].name} · ${config.customPanels[i].port}',
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: AppText.body,
                  ),
                ),
                IconBtn(
                  icon: Icons.delete_outline_rounded,
                  tooltip: '删除',
                  onPressed: () => notifier.removePanel(i),
                ),
              ],
            ),
            const SizedBox(height: AppSpacing.sm),
          ],
          const Divider(),
          const SizedBox(height: AppSpacing.sm),
          _field('名称', _name, TextInputType.text),
          const SizedBox(height: AppSpacing.md),
          _field('端口', _port, TextInputType.number),
          const SizedBox(height: AppSpacing.md),
          _field('路径', _path, TextInputType.text),
          const SizedBox(height: AppSpacing.lg),
          PrimaryButton(label: '保存', expand: true, onPressed: _save),
        ],
      ),
    );
  }

  Widget _field(
    String label,
    TextEditingController controller,
    TextInputType type,
  ) {
    final palette = context.palette;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Text(label, style: AppText.meta.copyWith(color: palette.textMuted)),
        const SizedBox(height: AppSpacing.xs),
        SizedBox(
          height: 48,
          child: TextField(
            controller: controller,
            keyboardType: type,
            style: AppText.body.copyWith(color: palette.textPrimary),
            decoration: InputDecoration(
              filled: true,
              fillColor: palette.surface2,
              contentPadding: const EdgeInsets.symmetric(
                horizontal: AppSpacing.md,
              ),
              enabledBorder: OutlineInputBorder(
                borderSide: BorderSide(color: palette.lineStrong),
                borderRadius: BorderRadius.circular(AppRadius.sm),
              ),
              focusedBorder: OutlineInputBorder(
                borderSide: BorderSide(color: palette.brand),
                borderRadius: BorderRadius.circular(AppRadius.sm),
              ),
            ),
          ),
        ),
      ],
    );
  }

  void _save() {
    final name = _name.text.trim();
    final port = int.tryParse(_port.text.trim()) ?? 0;
    if (name.isEmpty || port <= 0 || port > 65535) {
      Navigator.of(context).maybePop();
      return;
    }
    ref
        .read(ps5ToolsConfigProvider.notifier)
        .addPanel(
          Ps5CustomPanel(name: name, port: port, path: _path.text.trim()),
        );
    Navigator.of(context).pop();
  }
}
