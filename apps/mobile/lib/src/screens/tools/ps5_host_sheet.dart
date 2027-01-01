/// PS5 主机配置弹层：手动填写主机 IP、显示名与唤醒用 MAC。
///
/// 不再扫描本地主机；IP 必填且需为合法 IPv4，MAC 可留空（唤醒时按 IP
/// 自动做 ARP 解析，解析不到再由弹层提示手动填写）。
library;

import 'package:flutter/material.dart';

import '../../services/ps5_wake_service.dart';
import '../../theme/app_theme.dart';
import '../../widgets/app_sheet.dart';
import '../../widgets/app_ui.dart';

/// 主机配置弹层的输入结果。
class Ps5HostInput {
  const Ps5HostInput({required this.ip, required this.name, required this.mac});

  final String ip;
  final String name;
  final String mac;
}

/// 打开主机配置弹层；取消或校验失败返回 `null`。
///
/// [error] 为外部带入的提示（如自动解析 MAC 失败），未操作前一直显示。
Future<Ps5HostInput?> showPs5HostSheet(
  BuildContext context, {
  required String ip,
  required String name,
  required String mac,
  String? error,
}) {
  return showAppSheet<Ps5HostInput>(
    context,
    builder: (_) => _HostSheetBody(ip: ip, name: name, mac: mac, error: error),
  );
}

class _HostSheetBody extends StatefulWidget {
  const _HostSheetBody({
    required this.ip,
    required this.name,
    required this.mac,
    this.error,
  });

  final String ip;
  final String name;
  final String mac;
  final String? error;

  @override
  State<_HostSheetBody> createState() => _HostSheetBodyState();
}

class _HostSheetBodyState extends State<_HostSheetBody> {
  late final TextEditingController _ip = TextEditingController(text: widget.ip);
  late final TextEditingController _name = TextEditingController(
    text: widget.name,
  );
  late final TextEditingController _mac = TextEditingController(
    text: widget.mac,
  );
  String? _error;

  @override
  void initState() {
    super.initState();
    _error = widget.error;
  }

  @override
  void dispose() {
    _ip.dispose();
    _name.dispose();
    _mac.dispose();
    super.dispose();
  }

  void _save() {
    final ip = _ip.text.trim();
    final mac = _mac.text.trim();
    if (ip.isNotEmpty && !Ps5WakeService.isValidIpv4(ip)) {
      setState(() => _error = 'IP 地址格式无效，例如 192.168.1.50');
      return;
    }
    if (mac.isNotEmpty && !Ps5WakeService.isValidMac(mac)) {
      setState(() => _error = 'MAC 地址格式无效，例如 AA:BB:CC:DD:EE:FF');
      return;
    }
    Navigator.of(
      context,
    ).pop(Ps5HostInput(ip: ip, name: _name.text.trim(), mac: mac));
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
          Row(
            children: [
              Expanded(child: Text('主机配置', style: AppText.cardTitle)),
              IconBtn(
                icon: Icons.close_rounded,
                tooltip: '关闭',
                onPressed: () => Navigator.of(context).maybePop(),
              ),
            ],
          ),
          const SizedBox(height: AppSpacing.md),
          _field('主机 IP', _ip, TextInputType.url, hint: '192.168.1.50'),
          const SizedBox(height: AppSpacing.md),
          _field('显示名称', _name, TextInputType.text, hint: 'PS5'),
          const SizedBox(height: AppSpacing.md),
          _field(
            'MAC 地址（唤醒用，留空自动解析）',
            _mac,
            TextInputType.text,
            hint: 'AA:BB:CC:DD:EE:FF',
          ),
          if (_error != null) ...[
            const SizedBox(height: AppSpacing.md),
            Text(_error!, style: AppText.meta.copyWith(color: palette.danger)),
          ],
          const SizedBox(height: AppSpacing.lg),
          PrimaryButton(label: '保存', expand: true, onPressed: _save),
        ],
      ),
    );
  }

  Widget _field(
    String label,
    TextEditingController controller,
    TextInputType type, {
    String? hint,
  }) {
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
            autocorrect: false,
            decoration: InputDecoration(
              hintText: hint,
              hintStyle: AppText.body.copyWith(color: palette.textSubtle),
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
            style: AppText.body.copyWith(color: palette.textPrimary),
          ),
        ),
      ],
    );
  }
}
