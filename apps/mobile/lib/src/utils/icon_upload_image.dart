/// 手机相册选图，并压成能塞进控制通道单帧的图标载荷。
///
/// 手机上的照片动辄几 MB，直接 base64 会超过服务端 WebSocket 的 128 KiB 单帧
/// 上限（超限是直接断开连接，不是回一个错误码）。这里在客户端先缩放再编码，
/// 保证载荷留有余量；服务端仍会按同一套规范化流程处理一次，两边结果一致。
library;

import 'dart:convert';
import 'dart:typed_data';
import 'dart:ui' as ui;

import 'package:image_picker/image_picker.dart';

/// 上传前把长边缩到这个像素数。
///
/// 服务端会把图标规范化成 128×128，这里留一倍余量，避免服务端二次缩放时把
/// 细线条糊掉（很多程序的图标边缘只有 1 像素宽）。
const int uploadedIconEdge = 256;

/// 上传载荷的上限：控制通道单帧 128 KiB，JSON 外壳与请求 id 也要占位。
const int uploadedIconMaxBytes = 96 * 1024;

/// 依次尝试的长边：大图先按 256 编，超预算再降，直到装进单帧。
const List<int> _candidateEdges = <int>[uploadedIconEdge, 128, 96];

/// 从相册挑一张图并编码成图标载荷；用户取消时返回 `null`。
///
/// # Throws
/// 图片无法解码（损坏、格式不支持）或压不进单帧预算时抛出 [FormatException]，
/// 与"用户取消"区分开：后者不需要打扰用户，前者必须提示换一张。
Future<String?> pickUploadedIconPayload(ImagePicker picker) async {
  // 先让 picker 自己压一道：不传尺寸限制时相册原图可能是一张 12 MP 的照片，
  // 解码进内存再缩放对本机也是浪费。
  final file = await picker.pickImage(
    source: ImageSource.gallery,
    maxWidth: 1024,
    maxHeight: 1024,
    imageQuality: 92,
  );
  if (file == null) return null;
  final raw = await file.readAsBytes();
  final payload = await encodeIconPayload(raw);
  if (payload == null) {
    throw const FormatException('这张图片无法作为图标，请换一张 png / jpg 图片');
  }
  return payload;
}

/// 把任意位图字节压成图标载荷；无法解码或压不进预算时返回 `null`。
///
/// 单独暴露是为了让调用方在测试或预览里复用同一套编码规则。
Future<String?> encodeIconPayload(Uint8List raw) async {
  final size = await _decodeSize(raw);
  if (size == null) return null;
  for (final edge in _candidateEdges) {
    final png = await _scaleToPng(raw, size, edge);
    if (png == null) continue;
    final payload = base64Encode(png);
    if (payload.length <= uploadedIconMaxBytes) return payload;
  }
  return null;
}

/// 读取位图的像素尺寸；解码失败返回 `null`。
Future<({int width, int height})?> _decodeSize(Uint8List raw) async {
  try {
    final codec = await ui.instantiateImageCodec(raw);
    final frame = await codec.getNextFrame();
    final image = frame.image;
    final size = (width: image.width, height: image.height);
    image.dispose();
    codec.dispose();
    return size;
  } catch (_) {
    return null;
  }
}

/// 等比缩放到长边 `edge` 并编码为 PNG；只缩不放。
Future<Uint8List?> _scaleToPng(
  Uint8List raw,
  ({int width, int height}) size,
  int edge,
) async {
  final longest = size.width > size.height ? size.width : size.height;
  // 只给长边那一侧，编解码器会自己等比缩放；两侧都给会拉伸变形。
  final targetWidth = size.width >= size.height ? edge : null;
  final targetHeight = size.height > size.width ? edge : null;
  final shouldScale = longest > edge;
  try {
    final codec = await ui.instantiateImageCodec(
      raw,
      targetWidth: shouldScale ? targetWidth : null,
      targetHeight: shouldScale ? targetHeight : null,
      allowUpscaling: false,
    );
    final frame = await codec.getNextFrame();
    final image = frame.image;
    final data = await image.toByteData(format: ui.ImageByteFormat.png);
    image.dispose();
    codec.dispose();
    return data?.buffer.asUint8List();
  } catch (_) {
    return null;
  }
}
