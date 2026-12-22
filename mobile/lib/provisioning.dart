import 'dart:convert';

const configUuid = 'd91fc004-cc92-4e99-9c67-2f7396311bce';
const networkUuid = 'd91fc005-cc92-4e99-9c67-2f7396311bce';

List<List<int>> provisioningFrames(Map<String, String> config, {int? utcMs}) {
  final ssid = utf8.encode(config['ssid'] ?? '');
  final password = utf8.encode(config['password'] ?? '');
  final unified = config.containsKey('mode');
  final keepWifi =
      unified && !config.containsKey('ssid') && !config.containsKey('password');
  if (!keepWifi && (ssid.isEmpty || ssid.length > 32)) {
    throw const FormatException(
      'Название Wi-Fi должно занимать от 1 до 32 байт UTF-8.',
    );
  }
  if (password.isNotEmpty && (password.length < 8 || password.length > 63)) {
    throw const FormatException(
      'Пароль Wi-Fi — от 8 до 63 байт. Для открытой сети оставь пустым.',
    );
  }
  final payload = utf8.encode(jsonEncode({...config, 'utcMs': ?utcMs}));
  final version = unified ? 2 : 1;
  if (payload.length >= (unified ? 3072 : 1024)) {
    throw const FormatException('Настройки слишком длинные.');
  }
  return [
    [version, 0],
    for (var offset = 0; offset < payload.length; offset += 16)
      [version, 1, offset & 255, offset >> 8, ...payload.skip(offset).take(16)],
    [version, 2],
  ];
}

class NetworkStatus {
  NetworkStatus(List<int> bytes) {
    unified = bytes.length == 14 && bytes[0] == 2;
    if (!unified && (bytes.length != 4 || bytes[0] != 1)) {
      throw const FormatException('Обнови прошивку ESP32.');
    }
    if (unified) {
      final flags = bytes[4];
      laboratory = flags & 1 != 0;
      relay = flags & 2 != 0;
      local = flags & 4 != 0;
      hasProfile = flags & 8 != 0;
      role = flags & 16 != 0 ? 'B' : 'A';
      hasAccount = flags & 32 != 0;
      recentRoute = flags & 64 != 0
          ? 'B'
          : flags & 128 != 0
          ? 'L'
          : '';
      period = bytes[5];
      if (hasProfile) {
        primary = bytes.sublist(6, 10).join('.');
        backup = bytes.sublist(10, 14).join('.');
      }
    }
    configured = bytes[1] & 1 != 0;
    wifi = bytes[1] & 2 != 0;
    cloud = bytes[1] & 4 != 0;
    storageError = bytes[1] & 8 != 0;
    clockSupported = bytes[1] & 16 != 0;
    rtcReady = bytes[1] & 32 != 0;
    timeFromRtc = bytes[1] & 64 != 0;
    timeKnown = bytes[1] & 128 != 0;
    queued = bytes[2];
    lost = bytes[3];
  }
  String recentRoute = '';
  bool hasAccount = false;
  String get connection {
    if (laboratory && recentRoute == 'B') return 'Недавняя доставка через B';
    if (laboratory && recentRoute == 'L') {
      return 'Недавняя запись на резервный L';
    }
    if (unified && !laboratory && !hasAccount) return 'Аккаунт не привязан';
    return cloud ? 'Облако на связи' : 'Нет подтверждения от C';
  }

  late final bool unified;
  bool laboratory = false, relay = true, local = true, hasProfile = false;
  String role = '', primary = '', backup = '';
  int period = 5;
  late final bool configured, wifi, cloud, storageError;
  late final bool clockSupported, rtcReady, timeFromRtc, timeKnown;
  late final int queued, lost;
}
