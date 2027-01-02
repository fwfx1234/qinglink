/// 应用内 Web 管理面板页：在 WebView 中打开面板，
/// 让面板自身的「上传 / 选择文件」能直接使用应用已下载的 payload。
library;

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:url_launcher/url_launcher.dart';
import 'package:webview_flutter/webview_flutter.dart';
import 'package:webview_flutter_android/webview_flutter_android.dart';

import '../../theme/app_theme.dart';
import '../../utils/snackbar_extension.dart';
import '../../widgets/app_ui.dart';
import '../common/sub_page_widgets.dart';
import 'ps5_panel_file_selector.dart';

/// 应用内面板 WebView 页。
class Ps5PanelWebScreen extends ConsumerStatefulWidget {
  const Ps5PanelWebScreen({
    super.key,
    required this.url,
    required this.title,
  });

  final String url;
  final String title;

  @override
  ConsumerState<Ps5PanelWebScreen> createState() => _Ps5PanelWebScreenState();
}

class _Ps5PanelWebScreenState extends ConsumerState<Ps5PanelWebScreen> {
  late final WebViewController _controller;
  int _progress = 0;
  bool _loadFailed = false;

  @override
  void initState() {
    super.initState();
    _controller = WebViewController()
      ..setJavaScriptMode(JavaScriptMode.unrestricted)
      ..setNavigationDelegate(
        NavigationDelegate(
          onProgress: (value) {
            if (!mounted) return;
            setState(() {
              _progress = value;
              if (value >= 100) _loadFailed = false;
            });
          },
          onPageStarted: (_) {
            if (mounted) setState(() => _loadFailed = false);
          },
          onWebResourceError: (error) {
            if (error.isForMainFrame == true && mounted) {
              setState(() => _loadFailed = true);
            }
          },
        ),
      )
      ..loadRequest(Uri.parse(widget.url));

    final platform = _controller.platform;
    if (platform is AndroidWebViewController) {
      platform
        ..setAllowFileAccess(true)
        ..setAllowContentAccess(true)
        ..setMediaPlaybackRequiresUserGesture(false)
        ..setOnShowFileSelector(
          (params) => pickFilesForWebView(
            context: context,
            ref: ref,
            params: params,
          ),
        );
    }
  }

  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    return PopScope<Object?>(
      canPop: false,
      onPopInvokedWithResult: (didPop, _) async {
        if (didPop) return;
        if (await _controller.canGoBack()) {
          await _controller.goBack();
        } else if (context.mounted) {
          Navigator.of(context).pop();
        }
      },
      child: Scaffold(
        backgroundColor: palette.background,
        body: SafeArea(
          bottom: false,
          child: Column(
            children: [
              SubTopBar(title: widget.title),
              if (_progress > 0 && _progress < 100)
                LinearProgressIndicator(
                  value: _progress / 100,
                  minHeight: 2,
                  backgroundColor: palette.line,
                  color: palette.brand,
                ),
              Expanded(
                child: _loadFailed
                    ? _FailureView(
                        url: widget.url,
                        onRetry: () {
                          setState(() {
                            _loadFailed = false;
                            _progress = 0;
                          });
                          _controller.loadRequest(Uri.parse(widget.url));
                        },
                        onExternal: _openExternal,
                      )
                    : WebViewWidget(controller: _controller),
              ),
            ],
          ),
        ),
      ),
    );
  }

  Future<void> _openExternal() async {
    final uri = Uri.parse(widget.url);
    if (!await launchUrl(uri, mode: LaunchMode.externalApplication) &&
        mounted) {
      context.showErrorSnackBar('无法打开 ${widget.url}');
    }
  }
}

/// WebView 加载失败时的兜底视图：重试或改用系统浏览器。
class _FailureView extends StatelessWidget {
  const _FailureView({
    required this.url,
    required this.onRetry,
    required this.onExternal,
  });

  final String url;
  final VoidCallback onRetry;
  final VoidCallback onExternal;

  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    return Center(
      child: Padding(
        padding: const EdgeInsets.all(AppSpacing.xl),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Icon(
              Icons.cloud_off_rounded,
              size: 44,
              color: palette.textSubtle,
            ),
            const SizedBox(height: AppSpacing.md),
            Text(
              '面板加载失败',
              style: AppText.rowTitle.copyWith(color: palette.textPrimary),
            ),
            const SizedBox(height: AppSpacing.sm),
            Text(
              url,
              textAlign: TextAlign.center,
              style: AppText.meta.copyWith(color: palette.textMuted),
            ),
            const SizedBox(height: AppSpacing.lg),
            PrimaryButton(
              label: '重试',
              expand: true,
              onPressed: onRetry,
            ),
            const SizedBox(height: AppSpacing.md),
            SecondaryButton(
              label: '系统浏览器打开',
              expand: true,
              onPressed: onExternal,
            ),
          ],
        ),
      ),
    );
  }
}
