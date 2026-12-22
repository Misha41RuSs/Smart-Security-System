import 'dart:convert';
import 'dart:io';

import 'package:file_selector/file_selector.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:smart_security/ble_security.dart';
import 'package:smart_security/provisioning.dart';
import 'package:smart_security/stand_profile.dart';
import 'package:smart_security/wifi_page.dart';

NetworkStatus state({int flags = 15}) =>
    NetworkStatus([2, 7, 3, 0, flags, 5, 192, 168, 0, 8, 192, 168, 0, 8]);

class FakeBoard extends BleSecurity {
  FakeBoard({this.flags = 15});
  final int flags;
  Map<String, String>? saved;
  @override
  bool get ready => true;
  @override
  Future<NetworkStatus> networkStatus() async => state(flags: flags);
  @override
  Future<void> configureNetwork(Map<String, String> config) async {
    saved = config;
  }
}

Map<String, String> settings(
  NetworkStatus node, {
  String host = '10.1.2.3',
  String period = '5',
  StandProfile? profile,
}) => labSettings(
  node: node,
  profile: profile,
  host: host,
  localHost: '',
  relay: true,
  local: false,
  seconds: period,
);

void main() {
  test(
    'direct connection, recent reserve and missing account are distinct',
    () {
      expect(state(flags: 0).connection, contains('не привязан'));
      expect(state(flags: 32).connection, contains('на связи'));
      expect(state(flags: 15 + 64).connection, contains('через B'));
      expect(state(flags: 15 + 128).connection, contains('резервный L'));
    },
  );
  test(
    'v2 status and readdress without transmitting secrets or changing Wi-Fi',
    () {
      final node = state(flags: 31);
      expect(node.role, 'B');
      expect(
        node.laboratory && node.hasProfile && node.local && node.relay,
        isTrue,
      );
      expect(node.primary, '192.168.0.8');
      final config = {'mode': 'lab', ...settings(node)};
      expect(config['localHost'], '10.1.2.3');
      expect(config['labHost'], '10.1.2.3');
      expect(config['local'], '0');
      expect(config.keys, isNot(contains('key')));
      expect(config.keys, isNot(contains('password')));
      expect(provisioningFrames(config).first, [2, 0]);
      expect(provisioningFrames({'mode': 'account'}).last, [2, 2]);
    },
  );

  test(
    'reject malformed v2, absent first profile, wrong role, IP and interval',
    () {
      expect(() => NetworkStatus([2, 0, 0, 0]), throwsFormatException);
      expect(() => settings(state(flags: 0)), throwsFormatException);
      expect(
        () => settings(NetworkStatus([1, 0, 0, 0])),
        throwsFormatException,
      );
      for (final ip in [
        '0.0.0.0',
        '172.32.0.1',
        '10.1.2.3:8443',
        'https://10.1.2.3',
        '127.0.0.1',
      ]) {
        expect(() => settings(state(), host: ip), throwsFormatException);
      }
      for (final n in ['0', '256', '-1', '1.2']) {
        expect(() => settings(state(), period: n), throwsFormatException);
      }
      expect(
        () => StandProfile.parse(
          '{"version":1,"role":"B","host":"10.0.0.2","ca":"AA=="}',
          'A',
        ),
        throwsFormatException,
      );
      expect(
        () => provisioningFrames({'mode': 'lab', 'ca': 'x' * 3072}),
        throwsFormatException,
      );
    },
  );

  testWidgets('phone changes mode and saves account without replacing Wi-Fi', (
    tester,
  ) async {
    final board = FakeBoard();
    await tester.pumpWidget(MaterialApp(home: WifiPage(ble: board)));
    await tester.pumpAndSettle();
    expect(find.text('Стенд ВКР'), findsOneWidget);
    expect(find.text('Ключи сохранены на ESP32'), findsOneWidget);
    await tester.tap(find.text('Аккаунт'));
    await tester.pumpAndSettle();
    final save = find.text('Сохранить и перезапустить ESP32');
    await tester.scrollUntilVisible(
      save,
      220,
      scrollable: find.byType(Scrollable).first,
    );
    await tester.pumpAndSettle();
    await tester.tap(save);
    await tester.pumpAndSettle();
    expect(board.saved, {'mode': 'account'});
    expect(find.textContaining('подтвердила запись'), findsOneWidget);
    await tester.pumpWidget(const SizedBox());
    board.dispose();
  });

  testWidgets('first import reports cancel and wrong node beside the picker', (
    tester,
  ) async {
    final board = FakeBoard(flags: 7);
    var calls = 0;
    await tester.pumpWidget(
      MaterialApp(
        home: WifiPage(
          ble: board,
          pickProfile: (role) async {
            expect(role, 'A');
            if (++calls == 1) return null;
            return StandProfile.parse(
              '{"version":1,"role":"B","host":"10.0.0.2","ca":"AA=="}',
              role,
            );
          },
        ),
      ),
    );
    await tester.pumpAndSettle();
    final open = find.text('Открыть профиль из Файлов');
    await tester.ensureVisible(open);
    await tester.pumpAndSettle();
    await tester.tap(open);
    await tester.pumpAndSettle();
    expect(find.textContaining('Файл не выбран'), findsOneWidget);
    await tester.tap(open);
    await tester.pumpAndSettle();
    expect(find.textContaining('Выбери ESP32-A.json'), findsOneWidget);
    await tester.pump(const Duration(seconds: 3));
    final save = find.text('Сохранить и перезапустить ESP32');
    await tester.scrollUntilVisible(
      save,
      220,
      scrollable: find.byType(Scrollable).first,
    );
    await tester.pumpAndSettle();
    expect(
      tester
          .widget<FilledButton>(
            find.widgetWithText(
              FilledButton,
              'Сохранить и перезапустить ESP32',
            ),
          )
          .onPressed,
      isNull,
    );
    expect(board.saved, isNull);
    await tester.pumpWidget(const SizedBox());
    board.dispose();
  });

  test(
    'unreadable file and invalid certificate have distinct errors',
    () async {
      for (final (raw, message) in [
        ('', 'пуст'),
        ('x' * 4097, '4 КБ'),
        (
          '{"version":1,"role":"account","host":"10.0.0.2","ca":"MAA="}',
          'сертификат',
        ),
      ]) {
        await expectLater(
          StandProfile.readFile(XFile.fromData(utf8.encode(raw)), 'account'),
          throwsA(
            isA<FormatException>().having(
              (e) => e.message,
              'message',
              contains(message),
            ),
          ),
        );
      }
    },
  );

  // Optional integration fixture generated by backend/lab from a disposable CA.
  final directory = Platform.environment['VKR_TEST_PROFILES'];
  if (directory != null) {
    for (final role in ['A', 'B']) {
      testWidgets('import $role from Files, poll BLE, then save explicitly', (
        tester,
      ) async {
        final board = FakeBoard(flags: role == 'A' ? 7 : 23);
        final data = File('$directory/ESP32-$role.json').readAsBytesSync();
        final profile = StandProfile.parse(utf8.decode(data), role);
        await tester.pumpWidget(
          MaterialApp(
            home: WifiPage(
              ble: board,
              pickProfile: (requested) => StandProfile.readFile(
                XFile.fromData(utf8.encode('\uFEFF${utf8.decode(data)}')),
                requested,
              ),
            ),
          ),
        );
        await tester.pumpAndSettle();
        final open = find.text('Открыть профиль из Файлов');
        await tester.ensureVisible(open);
        await tester.pumpAndSettle();
        await tester.tap(open);
        await tester.pumpAndSettle();
        await tester.pump(const Duration(seconds: 3));
        await tester.pumpAndSettle();
        expect(
          find.text('Профиль готов к записи').hitTestable(),
          findsOneWidget,
        );
        expect(board.saved, isNull);
        final save = find.text('Сохранить и перезапустить ESP32');
        await tester.scrollUntilVisible(
          save,
          220,
          scrollable: find.byType(Scrollable).first,
        );
        await tester.pumpAndSettle();
        await tester.tap(save);
        await tester.pumpAndSettle();
        expect(board.saved, containsPair('role', role));
        expect(board.saved, containsPair('labHost', profile.host));
        expect(board.saved, containsPair('localHost', profile.host));
        expect(board.saved, containsPair('ca', profile.pem));
        expect(board.saved, isNot(contains('ssid')));
        expect(find.textContaining('подтвердила запись'), findsOneWidget);
        await tester.pumpWidget(const SizedBox());
        board.dispose();
      });
    }
    test('backend profiles become bounded BLE frames with a full PEM CA', () {
      StandProfile load(String file, String role) => StandProfile.parse(
        File('$directory/$file.json').readAsStringSync(),
        role,
      );
      final ca = load('account', 'account');
      for (final role in ['A', 'B']) {
        final node = state(flags: role == 'A' ? 0 : 16);
        final data = load('ESP32-$role', role);
        expect(data.pem, ca.pem);
        expect(data.createContext(preferDer: true), isA<SecurityContext>());
        expect(
          () => settings(state(flags: role == 'A' ? 16 : 0), profile: data),
          throwsFormatException,
        );
        final body = {
          'mode': 'lab',
          ...settings(node, profile: data),
          'ssid': 'стенд',
          'password': 'password',
        };
        final frames = provisioningFrames(body);
        expect(frames.first, [2, 0]);
        expect(frames.last, [2, 2]);
        final raw = <int>[];
        for (final frame in frames.skip(1).take(frames.length - 2)) {
          expect(frame.length, lessThanOrEqualTo(20));
          expect(frame[2] + 256 * frame[3], raw.length);
          raw.addAll(frame.skip(4));
        }
        expect(raw.length, greaterThan(1024));
        expect(jsonDecode(utf8.decode(raw)), body);
      }
    });
  }
}
