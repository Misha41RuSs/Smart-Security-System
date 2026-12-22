import 'dart:async';

import 'package:material_ui/material_ui.dart';

import 'ble_security.dart';
import 'cloud_api.dart';
import 'cloud_page.dart';
import 'provisioning.dart';
import 'stand_profile.dart';

class WifiPage extends StatefulWidget {
  const WifiPage({
    required this.ble,
    this.pickProfile = StandProfile.pick,
    super.key,
  });
  final Future<StandProfile?> Function(String) pickProfile;
  final BleSecurity ble;
  @override
  State<WifiPage> createState() => _WifiPageState();
}

class _WifiPageState extends State<WifiPage> {
  bool laboratory = false,
      relay = true,
      local = true,
      initialized = false,
      applied = false;
  bool keepWifi = false;
  StandProfile? imported;
  String? importMessage;
  bool picking = false;
  bool get needsProfile =>
      laboratory && unified && !status!.hasProfile && imported == null;
  late final int session;
  final backupHost = TextEditingController();
  final interval = TextEditingController(text: '5');
  final scroll = ScrollController();
  final importButton = GlobalKey();
  bool get unified => status?.unified == true;
  bool get sameNode => session == widget.ble.session;
  final labHost = TextEditingController();
  final ssid = TextEditingController();
  final password = TextEditingController();
  final name = TextEditingController();
  bool busy = false, linkCloud = false;
  String? message, selectedId;
  String? networkError;
  List<dynamic> devices = [];
  Map<String, String>? credentials;
  NetworkStatus? status;
  Timer? timer;
  bool checking = false;

  @override
  void initState() {
    super.initState();
    session = widget.ble.session;
    name.text = widget.ble.device?.name ?? 'ESP32';
    unawaited(checkStatus());
    timer = Timer.periodic(const Duration(seconds: 3), (_) => checkStatus());
  }

  @override
  void dispose() {
    timer?.cancel();
    labHost.dispose();
    backupHost.dispose();
    interval.dispose();
    scroll.dispose();
    ssid.dispose();
    password.dispose();
    name.dispose();
    super.dispose();
  }

  Future<void> checkStatus() async {
    if (busy || checking || applied) return;
    if (!widget.ble.ready || !sameNode) {
      if (mounted) {
        setState(() {
          status = null;
          networkError =
              'Соединение по Bluetooth прервано. Подключись к ESP32 заново.';
        });
      }
      return;
    }
    checking = true;
    try {
      final result = await widget.ble.networkStatus();
      if (busy || applied || !sameNode) return;
      if (mounted) {
        setState(() {
          if (!initialized && result.unified) {
            laboratory = result.laboratory;
            relay = result.relay;
            local = result.local;
            keepWifi = result.configured;
            labHost.text = result.primary;
            backupHost.text = result.backup == result.primary
                ? ''
                : result.backup;
            interval.text = result.period.toString();
            initialized = true;
          }
          status = result;
          networkError = null;
        });
      }
    } catch (error) {
      if (busy || applied || !sameNode) return;
      debugPrint('BLE network status read failed: $error');
      if (mounted) {
        setState(() {
          status = null;
          networkError = error is TimeoutException
              ? 'ESP32 не ответила на запрос статуса сети. Проверь Bluetooth-связь и повтори.'
              : 'Не удалось прочитать статус сети по Bluetooth. После перепрошивки переподключись к плате; при необходимости забудь ESP32 в настройках Bluetooth телефона и выполни сопряжение заново.';
        });
      }
    } finally {
      checking = false;
    }
  }

  Future<void> loadDevices() async {
    try {
      final result = await cloudSession.request('GET', '/api/devices');
      if (mounted) {
        setState(() {
          final role = widget.ble.state?.climateOnly == true
              ? 'CLIMATE'
              : 'SECURITY';
          devices = (result as List).where((d) => d['role'] == role).toList();
        });
      }
    } catch (e) {
      if (mounted) setState(() => message = cloudError(e));
    }
  }

  Future<void> importProfile() async {
    if (busy || status == null) return;
    final role = status!.role;
    FocusScope.of(context).unfocus();
    setState(() {
      busy = picking = true;
      importMessage = message = null;
    });
    try {
      final picked = await widget.pickProfile(role);
      if (!mounted) return;
      if (!sameNode || !widget.ble.ready) {
        throw const FormatException(
          'Связь с платой прервалась. Подключись к ней заново и повтори импорт.',
        );
      }
      if (picked == null) {
        setState(
          () => importMessage = 'Файл не выбран. Настройки не изменены.',
        );
        return;
      }
      setState(() {
        imported = picked;
        labHost.text = picked.host;
        backupHost.clear();
      });
    } catch (e) {
      if (mounted) {
        setState(() {
          importMessage = e is FormatException
              ? e.message
              : 'Не удалось прочитать профиль. Выбери файл ещё раз.';
        });
      }
    } finally {
      if (mounted) {
        setState(() => busy = picking = false);
        WidgetsBinding.instance.addPostFrameCallback((_) {
          final anchor = importButton.currentContext;
          if (mounted && anchor != null) {
            unawaited(Scrollable.ensureVisible(anchor, alignment: 0.4));
          }
        });
        unawaited(checkStatus());
      }
    }
  }

  Future<void> save() async {
    setState(() {
      busy = true;
      message = null;
    });
    bool bleStage = false;
    try {
      if (!widget.ble.ready || !sameNode || status == null) {
        throw const CloudException(
          'Сначала восстанови подключение к ESP32 по Bluetooth.',
        );
      }
      if (unified &&
          (widget.ble.state?.armed == true ||
              widget.ble.state?.siren == true)) {
        throw const FormatException(
          'Сними охрану и выключи сирену перед перезапуском.',
        );
      }
      final config = <String, String>{
        if (unified) 'mode': laboratory ? 'lab' : 'account',
        if (!keepWifi) ...{'ssid': ssid.text, 'password': password.text},
        if (laboratory)
          ...labSettings(
            node: status!,
            profile: imported,
            host: labHost.text.trim(),
            localHost: backupHost.text.trim(),
            relay: relay,
            local: local,
            seconds: interval.text.trim(),
          ),
      };
      provisioningFrames(
        config,
      ); // Validate before creating any cloud identity.
      if (linkCloud) {
        if (!cloudSession.signedIn) {
          throw const CloudException('Сначала войди в облако.');
        }
        if (credentials == null) {
          final dynamic result;
          if (selectedId == null) {
            if (name.text.trim().isEmpty) {
              throw const FormatException('Введи имя устройства.');
            }
            result = await cloudSession.request('POST', '/api/devices', {
              'name': name.text.trim(),
              'role': widget.ble.state?.climateOnly == true
                  ? 'CLIMATE'
                  : 'SECURITY',
            });
          } else {
            result = await cloudSession.request(
              'POST',
              '/api/devices/$selectedId/token',
              {},
            );
          }
          credentials = {
            'id': result['id'] as String,
            'token': result['token'] as String,
            'url': cloudSession.baseUrl,
          };
        }
        config.addAll(credentials!);
        final ca = cloudSession.caFor(credentials!['url']!);
        if (unified && ca != null) config['ca'] = ca;
      }
      if (!sameNode || !mounted) {
        throw const FormatException('Подключись к плате заново.');
      }
      bleStage = true;
      await widget.ble.configureNetwork(config);
      if (mounted) {
        password.clear();
        if (unified) {
          timer?.cancel();
          setState(() {
            applied = true;
            imported = null;
            credentials = null;
          });
        } else {
          setState(
            () => message =
                'Настройки сохранены на ESP32. Ожидаем подключения к сети.',
          );
        }
      }
    } catch (e) {
      if (mounted) {
        setState(
          () => message = e is FormatException
              ? e.message
              : bleStage
              ? 'ESP32 не подтвердила настройки. Проверь BLE-связь и прошивку, затем повтори.'
              : cloudError(e),
        );
      }
    } finally {
      if (mounted) {
        setState(() => busy = false);
        WidgetsBinding.instance.addPostFrameCallback((_) {
          if (mounted && scroll.hasClients && !applied) {
            scroll.jumpTo(scroll.position.maxScrollExtent);
          }
        });
        unawaited(checkStatus());
      }
    }
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(title: const Text('Wi-Fi выбранной ESP32')),
    body: applied
        ? Center(
            child: Padding(
              padding: const EdgeInsets.all(24),
              child: Column(
                mainAxisSize: MainAxisSize.min,
                children: [
                  const Icon(Icons.check_circle_outline, size: 48),
                  const SizedBox(height: 18),
                  const Text(
                    'ESP32 подтвердила запись. После перезапуска подключись заново и проверь связь. Если плата не перезапустилась, нажми EN.',
                  ),
                  const SizedBox(height: 16),
                  FilledButton(
                    onPressed: () => Navigator.of(context).pop(),
                    child: const Text('К устройствам'),
                  ),
                ],
              ),
            ),
          )
        : ListView(
            controller: scroll,
            padding: const EdgeInsets.all(16),
            children: [
              const Text(
                'Сеть 2,4 ГГц. Настройки передаются по защищённому Bluetooth и сохраняются на плате.',
              ),
              if (status != null)
                Card(
                  child: ListTile(
                    leading: Icon(status!.wifi ? Icons.wifi : Icons.wifi_off),
                    title: Text(
                      status!.wifi
                          ? 'Wi-Fi подключён'
                          : status!.configured
                          ? 'Подключаемся к Wi-Fi'
                          : 'Wi-Fi ещё не настроен',
                    ),
                    subtitle: Text(
                      '${status!.laboratory ? "ВКР · " : ""}${status!.connection} · тревог в очереди: ${status!.queued}',
                    ),
                  ),
                ),
              if (status?.clockSupported == true)
                ListTile(
                  leading: const Icon(Icons.schedule),
                  title: Text(
                    status!.rtcReady
                        ? 'DS3231: часы готовы'
                        : 'DS3231: время не подтверждено',
                  ),
                  subtitle: Text(
                    !status!.timeKnown
                        ? 'Для начальной установки времени сохрани настройки с телефона.'
                        : status!.timeFromRtc
                        ? 'Время восстановлено из DS3231'
                        : 'Время получено от телефона или по сети',
                  ),
                ),
              if (status?.storageError == true)
                const Text(
                  'Ошибка памяти или запуска сетевого модуля ESP32. Проверь Serial Monitor и таблицу разделов. Тревоги могут не сохраниться.',
                ),
              if ((status?.lost ?? 0) > 0)
                Text('Переполнение очереди, потеряно записей: ${status!.lost}'),
              if (unified) ...[
                const Divider(),
                Text('Узел ${status!.role} · режим работы'),
                const SizedBox(height: 8),
                SegmentedButton<bool>(
                  segments: const [
                    ButtonSegment(value: false, label: Text('Аккаунт')),
                    ButtonSegment(value: true, label: Text('Стенд ВКР')),
                  ],
                  selected: {laboratory},
                  onSelectionChanged: busy
                      ? null
                      : (values) => setState(() {
                          laboratory = values.first;
                          linkCloud = false;
                          message = null;
                        }),
                ),
                if (status!.configured)
                  SwitchListTile(
                    title: const Text('Сохранить текущую сеть Wi-Fi'),
                    value: keepWifi,
                    onChanged: busy
                        ? null
                        : (v) => setState(() => keepWifi = v),
                  ),
              ] else if (status != null)
                const Text(
                  'Старая прошивка. Для выбора режима один раз прошей универсальную версию.',
                ),
              if (!keepWifi) ...[
                TextField(
                  controller: ssid,
                  enabled: !busy,
                  autocorrect: false,
                  decoration: const InputDecoration(
                    labelText: 'Название Wi-Fi (SSID)',
                  ),
                ),
                TextField(
                  controller: password,
                  enabled: !busy,
                  obscureText: true,
                  decoration: const InputDecoration(labelText: 'Пароль Wi-Fi'),
                ),
                const SizedBox(height: 16),
              ],
              if (laboratory && unified) ...[
                const Divider(),
                ListTile(
                  contentPadding: EdgeInsets.zero,
                  leading: Icon(
                    imported != null
                        ? Icons.check_circle_outline
                        : Icons.vpn_key,
                  ),
                  title: Text(
                    imported != null
                        ? 'Профиль готов к записи'
                        : status!.hasProfile
                        ? 'Ключи сохранены на ESP32'
                        : 'Нужен профиль узла',
                  ),
                  subtitle: Text(
                    imported == null
                        ? 'ESP32-${status!.role}.json · только со своего Mac'
                        : 'ESP32-${imported!.role}.json · ${imported!.host}\nНажми «Сохранить и перезапустить ESP32» внизу.',
                  ),
                ),
                OutlinedButton.icon(
                  key: importButton,
                  onPressed: busy || !sameNode ? null : importProfile,
                  icon: const Icon(Icons.folder_open),
                  label: Text(
                    status!.hasProfile || imported != null
                        ? 'Заменить профиль'
                        : 'Открыть профиль из Файлов',
                  ),
                ),
                if (picking) const LinearProgressIndicator(),
                if (importMessage != null)
                  Semantics(
                    liveRegion: true,
                    child: Padding(
                      padding: const EdgeInsets.symmetric(vertical: 8),
                      child: Text(importMessage!),
                    ),
                  ),
                if (imported != null)
                  TextButton(
                    onPressed: busy
                        ? null
                        : () => setState(() {
                            importMessage = null;
                            imported = null;
                            labHost.text = status!.primary;
                            backupHost.text = status!.primary == status!.backup
                                ? ''
                                : status!.backup;
                          }),
                    child: const Text('Отменить импорт'),
                  ),
                const SizedBox(height: 12),
                TextField(
                  controller: labHost,
                  enabled: !busy,
                  autocorrect: false,
                  decoration: const InputDecoration(
                    labelText: 'Основной C · IPv4',
                    helperText: 'Например, 172.20.10.2 · HTTPS 8443',
                  ),
                ),
                SwitchListTile(
                  title: const Text('Резервный сервер L'),
                  value: local,
                  onChanged: busy ? null : (v) => setState(() => local = v),
                ),
                if (local)
                  TextField(
                    controller: backupHost,
                    enabled: !busy,
                    autocorrect: false,
                    decoration: const InputDecoration(
                      labelText: 'Резервный L · IPv4',
                      helperText: 'Пусто — тот же Mac · HTTPS 8444',
                    ),
                  ),
                SwitchListTile(
                  title: const Text('Ретрансляция BLE'),
                  subtitle: Text(
                    status!.role == 'A'
                        ? 'Передавать через B. Включи также на B.'
                        : 'Принимать от A и пересылать в C.',
                  ),
                  value: relay,
                  onChanged: busy ? null : (v) => setState(() => relay = v),
                ),
                TextField(
                  controller: interval,
                  enabled: !busy,
                  keyboardType: TextInputType.number,
                  decoration: const InputDecoration(
                    labelText: 'Период измерений, с',
                    helperText: '1–255 с · проверка связи каждые 3 с',
                  ),
                ),
                const SizedBox(height: 12),
                const Text(
                  'Режим ВКР ведёт отдельный архив. Для обмена между платами отсоедини телефон от обеих ESP32.',
                ),
              ],
              if (!laboratory)
                SwitchListTile(
                  title: const Text('Привязать к облачному аккаунту'),
                  value: linkCloud,
                  onChanged: busy
                      ? null
                      : (value) async {
                          setState(() {
                            linkCloud = value;
                          });
                          if (value && cloudSession.signedIn) {
                            await loadDevices();
                          }
                        },
                ),
              if (!laboratory && !linkCloud)
                const Text(
                  'Можно изменить только Wi-Fi, даже если облако недоступно. Существующая привязка к аккаунту сохранится.',
                ),
              if (linkCloud && !cloudSession.signedIn)
                TextButton(
                  onPressed: busy
                      ? null
                      : () async {
                          await Navigator.of(context).push(
                            MaterialPageRoute<void>(
                              builder: (_) => const CloudPage(),
                            ),
                          );
                          if (mounted) {
                            setState(() {});
                            if (cloudSession.signedIn) await loadDevices();
                          }
                        },
                  child: const Text('Войти в облако'),
                ),
              if (linkCloud && cloudSession.signedIn) ...[
                DropdownButtonFormField<String>(
                  initialValue: selectedId ?? '',
                  decoration: const InputDecoration(
                    labelText: 'Устройство в аккаунте',
                  ),
                  items: [
                    const DropdownMenuItem(
                      value: '',
                      child: Text('Добавить новое устройство'),
                    ),
                    for (final d in devices)
                      DropdownMenuItem(
                        value: d['id'] as String,
                        child: Text(d['name'] as String),
                      ),
                  ],
                  onChanged: busy
                      ? null
                      : (v) => setState(() {
                          selectedId = v == '' ? null : v;
                          credentials = null;
                        }),
                ),
                if (selectedId == null)
                  TextField(
                    controller: name,
                    enabled: !busy,
                    maxLength: 80,
                    decoration: const InputDecoration(
                      labelText: 'Имя устройства',
                    ),
                  ),
                if (selectedId != null)
                  const Text(
                    'Будет заменён ключ подключения выбранного устройства. Его история сохранится.',
                  ),
              ],
              const SizedBox(height: 16),
              FilledButton(
                onPressed: busy || status == null || !sameNode || needsProfile
                    ? null
                    : save,
                child: Text(
                  unified
                      ? 'Сохранить и перезапустить ESP32'
                      : 'Сохранить на ESP32',
                ),
              ),
              if (unified)
                const Text(
                  'Перед записью сними охрану и выключи сирену. Очереди сохраняются. При замене сервера ожидающие записи этого режима уйдут по новому адресу.',
                ),
              if (needsProfile)
                Text('Для записи выбери ESP32-${status!.role}.json выше.'),
              if (busy && !picking) const LinearProgressIndicator(),
              if (message != null)
                Padding(
                  padding: const EdgeInsets.all(12),
                  child: Text(message!),
                ),
              if (networkError != null) ...[
                Padding(
                  padding: const EdgeInsets.all(12),
                  child: Text(networkError!),
                ),
                TextButton(
                  onPressed: busy || checking ? null : checkStatus,
                  child: const Text('Повторить чтение статуса'),
                ),
              ],
            ],
          ),
  );
}
