import 'package:go_router/go_router.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter/foundation.dart';

import '../screens/control_center_screen.dart';
import '../screens/home_screen.dart';
import '../screens/mouse_keyboard_screen.dart';
import '../screens/connection_diagnose_screen.dart';
import '../screens/pairing_screen.dart';
import '../screens/processes_tab.dart';
import '../screens/scan_folder_screen.dart';
import '../screens/settings_tab.dart';
import '../screens/update_screen.dart';
import '../screens/shortcuts_screen.dart';
import '../screens/ir/tv_remote_screen.dart';
import '../screens/ir/ir_command_screen.dart';
import '../screens/ir/ir_macro_screen.dart';
import '../screens/ir/ir_remote_manage_screen.dart';
import '../screens/downloads/repo_config_screen.dart';
import '../screens/downloads/repo_downloads_screen.dart';
import '../screens/downloads/repo_release_files_screen.dart';
import '../screens/release_watch/release_watch_screen.dart';
import '../screens/tools/ps5_exploit_screen.dart';
import '../screens/tools/ps5_panel_web_screen.dart';
import '../screens/tools/ps5_panels_screen.dart';
import '../screens/tools/ps5_scan_screen.dart';
import '../screens/tools/ps5_send_screen.dart';
import '../screens/tools/ps5_tools_screen.dart';
import '../providers/auth_provider.dart';
import '../models/auth.dart';

/// Typed route names used by feature pages.
abstract final class AppRoutes {
  static const home = '/';
  static const controlCenter = '/control-center';
  static const mouse = '/mouse';
  static const pairing = '/pairing';
  static const diagnose = '/diagnose';
  static const processes = '/processes';
  static const scanFolder = '/scan-folder';
  static const settings = '/settings';
  static const update = '/update';
  static const shortcuts = '/shortcuts';
  static const tvRemote = '/tv-remote';
  static const irCommand = '/ir/command';
  static const irMacro = '/ir/macro';
  static const irManage = '/ir/manage';
  static const releaseWatch = '/release-watch';
  static const repoDownloads = '/repo-downloads';
  static const repoReleaseFiles = '/repo-release-files';
  static const repoConfig = '/repo-config';
  static const ps5Tools = '/ps5/tools';
  static const ps5Scan = '/ps5/scan';
  static const ps5Panels = '/ps5/panels';
  static const ps5PanelWeb = '/ps5/panel-web';
  static const ps5Send = '/ps5/send';
  static const ps5Exploit = '/ps5/exploit';
}

GoRouter buildAppRouter(Ref ref) => GoRouter(
  refreshListenable: _ProviderRefreshListenable(ref),
  redirect: (context, state) {
    final authenticated = ref.read(connectionProvider).isAuthenticated;
    // 只把真正需要 PC 的页面留在认证守卫后。配置、红外遥控、快捷键、
    // 诊断和更新都是本地能力（或局域网能力），未连接电脑时也应能进入。
    const offlineAllowed = <String>{
      AppRoutes.home,
      AppRoutes.pairing,
      AppRoutes.update,
      AppRoutes.settings,
      AppRoutes.shortcuts,
      AppRoutes.tvRemote,
      AppRoutes.irCommand,
      AppRoutes.irMacro,
      AppRoutes.irManage,
      AppRoutes.diagnose,
      AppRoutes.releaseWatch,
      AppRoutes.repoDownloads,
      AppRoutes.repoReleaseFiles,
      AppRoutes.repoConfig,
      AppRoutes.ps5Tools,
      AppRoutes.ps5Scan,
      AppRoutes.ps5Panels,
      AppRoutes.ps5PanelWeb,
      AppRoutes.ps5Send,
      AppRoutes.ps5Exploit,
    };
    if (!offlineAllowed.contains(state.uri.path) && !authenticated) {
      return AppRoutes.home;
    }
    return null;
  },
  initialLocation: AppRoutes.home,
  routes: [
    GoRoute(
      path: AppRoutes.home,
      name: 'home',
      builder: (_, _) => const HomeScreen(),
    ),
    GoRoute(
      path: AppRoutes.controlCenter,
      name: 'control-center',
      builder: (_, _) => const ControlCenterScreen(),
    ),
    GoRoute(
      path: AppRoutes.mouse,
      name: 'mouse',
      builder: (_, _) => const MouseKeyboardScreen(),
    ),
    GoRoute(
      path: AppRoutes.diagnose,
      name: 'diagnose',
      builder: (_, _) => const ConnectionDiagnoseScreen(),
    ),
    GoRoute(
      path: AppRoutes.pairing,
      name: 'pairing',
      builder: (_, _) => const PairingScreen(),
    ),
    GoRoute(
      path: AppRoutes.processes,
      name: 'processes',
      builder: (_, _) => const ProcessesTab(),
    ),
    GoRoute(
      path: AppRoutes.scanFolder,
      name: 'scan-folder',
      builder: (_, state) => ScanFolderScreen(
        // `game`（默认）或 `app`：决定扫描到的条目加入库后的分类。
        initialKind: state.uri.queryParameters['kind'] == 'app'
            ? 'app'
            : 'game',
      ),
    ),
    GoRoute(
      path: AppRoutes.settings,
      name: 'settings',
      builder: (_, _) => const SettingsTab(),
    ),
    GoRoute(
      path: AppRoutes.update,
      name: 'update',
      builder: (_, _) => const UpdateScreen(),
    ),
    GoRoute(
      path: AppRoutes.shortcuts,
      name: 'shortcuts',
      builder: (_, _) => const ShortcutsScreen(),
    ),
    GoRoute(
      path: AppRoutes.tvRemote,
      name: 'tv-remote',
      builder: (_, _) => const TvRemoteScreen(),
    ),
    GoRoute(
      path: AppRoutes.irCommand,
      name: 'ir-command',
      builder: (_, state) => IrCommandScreen(
        profileId: state.uri.queryParameters['profile'] ?? '',
      ),
    ),
    GoRoute(
      path: AppRoutes.irMacro,
      name: 'ir-macro',
      builder: (_, state) =>
          IrMacroScreen(profileId: state.uri.queryParameters['profile'] ?? ''),
    ),
    GoRoute(
      path: AppRoutes.irManage,
      name: 'ir-manage',
      builder: (_, _) => const IrRemoteManageScreen(),
    ),
    GoRoute(
      path: AppRoutes.releaseWatch,
      name: 'release-watch',
      builder: (_, _) => const ReleaseWatchScreen(),
    ),
    GoRoute(
      path: AppRoutes.repoDownloads,
      name: 'repo-downloads',
      builder: (_, _) => const RepoDownloadsScreen(),
    ),
    GoRoute(
      path: AppRoutes.repoReleaseFiles,
      name: 'repo-release-files',
      builder: (_, state) =>
          RepoReleaseFilesScreen(repo: state.uri.queryParameters['repo'] ?? ''),
    ),
    GoRoute(
      path: AppRoutes.repoConfig,
      name: 'repo-config',
      builder: (_, _) => const RepoConfigScreen(),
    ),
    GoRoute(
      path: AppRoutes.ps5Tools,
      name: 'ps5-tools',
      builder: (_, _) => const Ps5ToolsScreen(),
    ),
    GoRoute(
      path: AppRoutes.ps5Scan,
      name: 'ps5-scan',
      builder: (_, _) => const Ps5ScanScreen(),
    ),
    GoRoute(
      path: AppRoutes.ps5Panels,
      name: 'ps5-panels',
      builder: (_, _) => const Ps5PanelsScreen(),
    ),
    GoRoute(
      path: AppRoutes.ps5PanelWeb,
      name: 'ps5-panel-web',
      builder: (_, state) => Ps5PanelWebScreen(
        url: state.uri.queryParameters['url'] ?? '',
        title: state.uri.queryParameters['title'] ?? '管理面板',
      ),
    ),
    GoRoute(
      path: AppRoutes.ps5Send,
      name: 'ps5-send',
      builder: (_, _) => const Ps5SendScreen(),
    ),
    GoRoute(
      path: AppRoutes.ps5Exploit,
      name: 'ps5-exploit',
      builder: (_, _) => const Ps5ExploitScreen(),
    ),
  ],
);

final class _ProviderRefreshListenable extends ChangeNotifier {
  _ProviderRefreshListenable(Ref ref) {
    ref.listen<AuthState>(connectionProvider, (_, _) => notifyListeners());
  }
}
