import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:file_selector/file_selector.dart';

import 'provisioning.dart';

bool privateAddress(String text) {
  final ip = InternetAddress.tryParse(text);
  if (ip == null || ip.type != InternetAddressType.IPv4 || ip.address != text) {
    return false;
  }
  final b = ip.rawAddress;
  return b[0] == 10 ||
      (b[0] == 172 && b[1] >= 16 && b[1] <= 31) ||
      (b[0] == 192 && b[1] == 168);
}

Map<String, String> labSettings({
  required NetworkStatus node,
  required StandProfile? profile,
  required String host,
  required String localHost,
  required bool relay,
  required bool local,
  required String seconds,
}) {
  if (!node.unified || (profile != null && node.role != profile.role)) {
    throw const FormatException('Проверь роль и версию прошивки.');
  }
  if (!node.hasProfile && profile == null) {
    throw FormatException('Сначала импортируй ESP32-${node.role}.json.');
  }
  final backup = localHost.isEmpty ? host : localHost;
  if (!privateAddress(host) || !privateAddress(backup)) {
    throw const FormatException('Укажи локальный IPv4 без https и порта.');
  }
  final period = int.tryParse(seconds);
  if (period == null || period < 1 || period > 255) {
    throw const FormatException('Допустимый период от 1 до 255 с.');
  }
  return {
    'role': node.role,
    'labHost': host,
    'localHost': backup,
    'period': '$period',
    'relay': relay ? '1' : '0',
    'local': local ? '1' : '0',
    ...?profile?.credentials,
  };
}

class StandProfile {
  StandProfile._(this.role, this.host, this.der, this._key, this._pair);
  final String role, host;
  final Uint8List der;
  final String? _key, _pair;

  List<int> get trustBytes => Platform.isIOS ? der : utf8.encode(pem);

  String get pem {
    final body = base64Encode(der);
    final lines = RegExp('.{1,64}')
        .allMatches(body)
        .map((m) => m[0])
        .join('\n');
    return '-----BEGIN CERTIFICATE-----\n$lines\n-----END CERTIFICATE-----\n';
  }

  Map<String, String> get credentials => {
    'ca': pem,
    if (_key != null) 'key': _key,
    if (_pair != null) 'pair': _pair,
  };

  static StandProfile parse(String raw, String role) {
    const invalid = FormatException(
      'Некорректный профиль. Выбери JSON из .bench/iphone.',
    );
    if (raw.length > 4096) throw invalid;
    final Object? data;
    try {
      data = jsonDecode(raw);
    } on FormatException {
      throw invalid;
    }
    if (data is! Map<String, dynamic> ||
        data['version'] != 1 ||
        data['host'] is! String ||
        !privateAddress(data['host'] as String) ||
        data['ca'] is! String) {
      throw invalid;
    }
    if (data['role'] != role) {
      throw FormatException(
        role == 'account'
            ? 'Для входа нужен account.json.'
            : 'Выбери ESP32-$role.json для подключённой платы.',
      );
    }
    final isLab = role == 'A' || role == 'B';
    if ((!isLab && role != 'account') || data.length != (isLab ? 6 : 4)) {
      throw invalid;
    }
    if (isLab &&
        (data['key'] is! String ||
            data['pair'] is! String ||
            !RegExp(r'^[0-9a-f]{64}$').hasMatch(data['key'] as String) ||
            !RegExp(r'^[0-9a-f]{32}$').hasMatch(data['pair'] as String))) {
      throw invalid;
    }
    final Uint8List der;
    try {
      der = base64Decode(data['ca'] as String);
    } on FormatException {
      throw invalid;
    }
    if (der.isEmpty || der.first != 0x30) throw invalid;
    final result = StandProfile._(
      role,
      data['host'] as String,
      der,
      data['key'] as String?,
      data['pair'] as String?,
    );
    if (result.pem.length >= 1536) throw invalid;
    // Parse the private CA before sending any fragments or changing trust.
    try {
      SecurityContext().setTrustedCertificatesBytes(result.trustBytes);
    } catch (_) {
      throw invalid;
    }
    return result;
  }

  static Future<StandProfile?> pick(String role) async {
    const jsonFiles = XTypeGroup(
      label: 'JSON',
      extensions: ['json'],
      uniformTypeIdentifiers: ['public.json'],
    );
    final file = await openFile(acceptedTypeGroups: [jsonFiles]);
    if (file == null) return null;
    if (await file.length() > 4096) {
      throw const FormatException('Профиль слишком большой.');
    }
    return parse(await file.readAsString(), role);
  }
}
