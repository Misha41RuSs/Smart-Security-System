import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:smart_security/provisioning.dart';
import 'package:smart_security/cloud_api.dart';

void main() {
  test('UTF-8 settings survive 20-byte BLE frames with contiguous offsets', () {
    final config = {
      'ssid': 'Дом 2.4',
      'password': 'пароль12345',
      'url': 'https://home.example.ru:8443',
      'id': 'a' * 36,
      'token': 'b' * 64,
    };
    final frames = provisioningFrames(config);
    expect(frames.first, [1, 0]);
    expect(frames.last, [1, 2]);
    final payload = <int>[];
    for (final frame in frames.skip(1).take(frames.length - 2)) {
      expect(frame.length, lessThanOrEqualTo(20));
      expect(frame[2] | frame[3] << 8, payload.length);
      payload.addAll(frame.skip(4));
    }
    expect(jsonDecode(utf8.decode(payload)), config);
  });
  test('Wi-Fi validation uses byte lengths and supports open networks', () {
    expect(
      () => provisioningFrames({'ssid': 'я' * 17, 'password': '12345678'}),
      throwsFormatException,
    );
    expect(
      () => provisioningFrames({'ssid': 'home', 'password': 'short'}),
      throwsFormatException,
    );
    expect(provisioningFrames({'ssid': 'home', 'password': ''}), isNotEmpty);
  });
  test('cloud endpoint requires HTTPS and accepts an explicit port', () {
    expect(
      CloudSession.validateUrl('https://home.example.ru:8443/'),
      'https://home.example.ru:8443',
    );
    for (final value in [
      'http://home.example.ru',
      'https://user:pass@home.example.ru',
      'https://home.example.ru/api',
      'https://home.example.ru?key=x',
    ]) {
      expect(() => CloudSession.validateUrl(value), throwsFormatException);
    }
  });
  test(
    'BLE clock bootstrap uses a numeric UTC timestamp and preserves old status',
    () {
      final frames = provisioningFrames({
        'ssid': 'lab',
        'password': '',
      }, utcMs: 1800000000123);
      final bytes = frames
          .skip(1)
          .take(frames.length - 2)
          .expand((frame) => frame.skip(4));
      expect(jsonDecode(utf8.decode(bytes.toList()))['utcMs'], 1800000000123);
      expect(NetworkStatus([1, 7, 0, 0]).clockSupported, isFalse);
      final rtc = NetworkStatus([1, 0xf3, 5, 0]);
      expect(rtc.rtcReady && rtc.timeFromRtc && rtc.timeKnown, isTrue);
      expect(rtc.queued, 5);
    },
  );
  test(
    'private IPv4 gets the stand HTTPS port and public URLs stay explicit',
    () {
      expect(
        CloudSession.validateUrl('172.20.10.2'),
        'https://172.20.10.2:8443',
      );
      expect(CloudSession.isBenchIp('172.32.0.1'), isFalse);
      expect(CloudSession.isBenchIp('example.org'), isFalse);
      expect(() => CloudSession.validateUrl('8.8.8.8'), throwsFormatException);
    },
  );
  test('network status distinguishes Wi-Fi from reachable cloud', () {
    final offline = NetworkStatus([1, 3, 12, 2]);
    expect(offline.configured, isTrue);
    expect(offline.wifi, isTrue);
    expect(offline.cloud, isFalse);
    expect(offline.queued, 12);
    expect(offline.lost, 2);
    expect(NetworkStatus([1, 15, 0, 0]).storageError, isTrue);
    expect(() => NetworkStatus([0, 0]), throwsFormatException);
  });
}
