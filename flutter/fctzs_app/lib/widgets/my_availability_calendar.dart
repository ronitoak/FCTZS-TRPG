import 'package:flutter/material.dart';

import '../theme/app_theme.dart';
import 'common.dart';

const availabilitySlots = ['afternoon', 'night'];

String slotLabel(String slot) => slot == 'night' ? '夜' : '昼';

String statusSymbol(String? status) {
  switch (status) {
    case 'ok':
      return '○';
    case 'maybe':
      return '△';
    case 'ng':
      return '×';
    default:
      return '-';
  }
}

/// Web と同じ: none → ok → maybe → ng → none
String? cycleAvailabilityStatus(String? current) {
  switch (current) {
    case null:
    case '':
    case 'none':
      return 'ok';
    case 'ok':
      return 'maybe';
    case 'maybe':
      return 'ng';
    case 'ng':
      return 'none';
    default:
      return 'ok';
  }
}

String ymd(DateTime d) {
  String two(int n) => n.toString().padLeft(2, '0');
  return '${d.year}-${two(d.month)}-${two(d.day)}';
}

/// ログイン済みホーム向け。本体の月間グリッド＋一括入力シート。
class MyAvailabilityCalendar extends StatefulWidget {
  const MyAvailabilityCalendar({
    super.key,
    required this.playerId,
    this.sessions = const [],
    this.onSessionTap,
  });

  final String playerId;
  final List<Map<String, dynamic>> sessions;
  final void Function(String runId)? onSessionTap;

  @override
  State<MyAvailabilityCalendar> createState() => _MyAvailabilityCalendarState();
}

class _MyAvailabilityCalendarState extends State<MyAvailabilityCalendar> {
  DateTime _month = DateTime(DateTime.now().year, DateTime.now().month);
  Future<List<Map<String, dynamic>>>? _future;
  var _busy = false;

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    _future ??= _load();
  }

  Future<List<Map<String, dynamic>>> _load() {
    return ApiScope.of(context).fetchPlayerAvailabilities(
      playerId: widget.playerId,
      year: _month.year,
      month: _month.month,
    );
  }

  Future<void> _reload() async {
    final next = _load();
    setState(() => _future = next);
    await next;
  }

  void _shiftMonth(int delta) {
    setState(() {
      _month = DateTime(_month.year, _month.month + delta);
      _future = _load();
    });
  }

  Map<String, Map<String, String>> _indexRows(List<Map<String, dynamic>> rows) {
    final map = <String, Map<String, String>>{};
    for (final row in rows) {
      final date = row['target_date']?.toString() ?? '';
      final slot = row['time_slot']?.toString() ?? '';
      final status = row['status']?.toString() ?? '';
      if (date.isEmpty || slot.isEmpty) continue;
      map.putIfAbsent(date, () => {});
      map[date]![slot] = status.isEmpty ? 'none' : status;
    }
    return map;
  }

  Future<void> _openEditor(List<Map<String, dynamic>> rows) async {
    final indexed = _indexRows(rows);
    final saved = await showModalBottomSheet<bool>(
      context: context,
      isScrollControlled: true,
      builder: (ctx) => _AvailabilityEditorSheet(
        playerId: widget.playerId,
        month: _month,
        initial: indexed,
      ),
    );
    if (saved == true && mounted) {
      await _reload();
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(content: Text('予定を保存しました')),
        );
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final future = _future;
    if (future == null) {
      return const Padding(
        padding: EdgeInsets.all(16),
        child: Center(child: CircularProgressIndicator()),
      );
    }

    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        const Padding(
          padding: EdgeInsets.fromLTRB(16, 8, 16, 4),
          child: MutedText('赤く表示された日は予定が未入力です。昼・夜は -（未入力）／○／△／× です。日付をタップすると入力できます。'),
        ),
        Padding(
          padding: const EdgeInsets.symmetric(horizontal: 8),
          child: Row(
            children: [
              IconButton(
                onPressed: _busy ? null : () => _shiftMonth(-1),
                icon: const Icon(Icons.chevron_left),
              ),
              Expanded(
                child: Text(
                  '${_month.year}年 ${_month.month}月',
                  textAlign: TextAlign.center,
                  style: Theme.of(context).textTheme.titleMedium,
                ),
              ),
              IconButton(
                onPressed: _busy ? null : () => _shiftMonth(1),
                icon: const Icon(Icons.chevron_right),
              ),
              TextButton(
                onPressed: _busy
                    ? null
                    : () async {
                        setState(() => _busy = true);
                        try {
                          final rows = await future;
                          if (!mounted) return;
                          await _openEditor(rows);
                        } finally {
                          if (mounted) setState(() => _busy = false);
                        }
                      },
                child: const Text('一括入力'),
              ),
            ],
          ),
        ),
        FutureBuilder<List<Map<String, dynamic>>>(
          future: future,
          builder: (context, snapshot) {
            if (snapshot.connectionState != ConnectionState.done) {
              return const Padding(
                padding: EdgeInsets.all(24),
                child: Center(child: CircularProgressIndicator()),
              );
            }
            if (snapshot.hasError) {
              return Padding(
                padding: const EdgeInsets.all(16),
                child: MutedText('予定の読み込みに失敗: ${snapshot.error}'),
              );
            }
            final indexed = _indexRows(snapshot.data ?? const []);
            final rows = snapshot.data ?? const <Map<String, dynamic>>[];
            return Padding(
              padding: const EdgeInsets.fromLTRB(8, 0, 8, 8),
              child: _MonthGrid(
                month: _month,
                availability: indexed,
                sessions: widget.sessions,
                onDayTap: () => _openEditor(rows),
                onSessionTap: widget.onSessionTap,
              ),
            );
          },
        ),
      ],
    );
  }

}

const _weekdays = ['日', '月', '火', '水', '木', '金', '土'];

class _MonthGrid extends StatelessWidget {
  const _MonthGrid({
    required this.month,
    required this.availability,
    required this.sessions,
    required this.onDayTap,
    required this.onSessionTap,
  });

  final DateTime month;
  final Map<String, Map<String, String>> availability;
  final List<Map<String, dynamic>> sessions;
  final VoidCallback onDayTap;
  final void Function(String runId)? onSessionTap;

  @override
  Widget build(BuildContext context) {
    final daysInMonth = DateTime(month.year, month.month + 1, 0).day;
    final leading = DateTime(month.year, month.month, 1).weekday % 7;
    final cellCount = leading + daysInMonth;
    final padded = cellCount + (7 - cellCount % 7) % 7;
    final today = DateTime.now();

    final sessionsByDate = <String, List<Map<String, dynamic>>>{};
    for (final session in sessions) {
      final start = DateTime.tryParse(str(session['start'], ''));
      if (start == null) continue;
      final local = start.toLocal();
      if (local.year != month.year || local.month != month.month) continue;
      sessionsByDate.putIfAbsent(ymd(local), () => []).add(session);
    }
    for (final list in sessionsByDate.values) {
      list.sort((a, b) => str(a['start']).compareTo(str(b['start'])));
    }

    return Container(
      decoration: BoxDecoration(
        color: const Color(0xFFDDDDDD),
        border: Border.all(color: const Color(0xFFDDDDDD)),
        borderRadius: BorderRadius.circular(4),
      ),
      clipBehavior: Clip.antiAlias,
      child: Column(
        children: [
          Row(
            children: [
              for (var i = 0; i < 7; i++)
                Expanded(
                  child: Container(
                    alignment: Alignment.center,
                    margin: EdgeInsets.only(left: i == 0 ? 0 : 1),
                    padding: const EdgeInsets.symmetric(vertical: 6),
                    color: i == 0
                        ? const Color(0xFFFED7D7)
                        : i == 6
                            ? const Color(0xFFBEE3F8)
                            : const Color(0xFFF8F9FA),
                    child: Text(
                      _weekdays[i],
                      style: TextStyle(
                        fontSize: 12,
                        fontWeight: FontWeight.w700,
                        color: i == 0
                            ? const Color(0xFFC53030)
                            : i == 6
                                ? const Color(0xFF2B6CB0)
                                : FctzsColors.textMuted,
                      ),
                    ),
                  ),
                ),
            ],
          ),
          for (var start = 0; start < padded; start += 7)
            Padding(
              padding: const EdgeInsets.only(top: 1),
              child: IntrinsicHeight(
                child: Row(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    for (var col = 0; col < 7; col++)
                      Expanded(
                        child: Padding(
                          padding: EdgeInsets.only(left: col == 0 ? 0 : 1),
                          child: _cell(
                            index: start + col,
                            leading: leading,
                            daysInMonth: daysInMonth,
                            today: today,
                            sessionsByDate: sessionsByDate,
                          ),
                        ),
                      ),
                  ],
                ),
              ),
            ),
        ],
      ),
    );
  }

  Widget _cell({
    required int index,
    required int leading,
    required int daysInMonth,
    required DateTime today,
    required Map<String, List<Map<String, dynamic>>> sessionsByDate,
  }) {
    final day = index - leading + 1;
    if (day < 1 || day > daysInMonth) {
      return const ColoredBox(
        color: Color(0xFFFBFBFB),
        child: SizedBox(height: 72),
      );
    }
    final date = DateTime(month.year, month.month, day);
    final key = ymd(date);
    final slots = availability[key];
    final missing = slots == null ||
        slots.isEmpty ||
        !slots.values.any((s) => s == 'ok' || s == 'maybe' || s == 'ng');
    final isToday = date.year == today.year &&
        date.month == today.month &&
        date.day == today.day;
    final daySessions = sessionsByDate[key] ?? const [];

    return Material(
      color: missing
          ? const Color(0xFFFFF5F5)
          : isToday
              ? const Color(0xFFFFF8E1)
              : FctzsColors.surface,
      child: InkWell(
        onTap: onDayTap,
        child: Container(
          constraints: const BoxConstraints(minHeight: 72),
          padding: const EdgeInsets.all(3),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Align(
                alignment: Alignment.centerRight,
                child: Text(
                  '$day',
                  style: TextStyle(
                    fontSize: 12,
                    fontWeight: FontWeight.w700,
                    color: missing
                        ? const Color(0xFFC53030)
                        : FctzsColors.textMain,
                  ),
                ),
              ),
              Wrap(
                spacing: 2,
                runSpacing: 2,
                children: [
                  for (final slot in availabilitySlots)
                    _AvailabilityChip(
                      slot: slot,
                      status: slots?[slot] ?? 'none',
                    ),
                ],
              ),
              for (final session in daySessions)
                _SessionChip(
                  session: session,
                  onTap: () {
                    final runId = session['run_id']?.toString() ?? '';
                    if (runId.isNotEmpty) onSessionTap?.call(runId);
                  },
                ),
            ],
          ),
        ),
      ),
    );
  }
}

class _AvailabilityChip extends StatelessWidget {
  const _AvailabilityChip({required this.slot, required this.status});

  final String slot;
  final String status;

  @override
  Widget build(BuildContext context) {
    final color = switch (status) {
      'ok' => const Color(0xFF2F855A),
      'maybe' => const Color(0xFFB7791F),
      'ng' => const Color(0xFFC53030),
      _ => const Color(0xFF718096),
    };
    final bg = switch (status) {
      'ok' => const Color(0xFFF0FFF4),
      'maybe' => const Color(0xFFFFFFF0),
      'ng' => const Color(0xFFFFF5F5),
      _ => const Color(0xFFF7FAFC),
    };
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 2, vertical: 1),
      decoration: BoxDecoration(
        color: bg,
        border: Border.all(color: color),
        borderRadius: BorderRadius.circular(3),
      ),
      child: Text(
        '${slotLabel(slot)}${statusSymbol(status)}',
        style: TextStyle(
          fontSize: 9,
          fontWeight: FontWeight.w700,
          color: color,
          height: 1.1,
        ),
      ),
    );
  }
}

class _SessionChip extends StatelessWidget {
  const _SessionChip({required this.session, required this.onTap});

  final Map<String, dynamic> session;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final start = DateTime.tryParse(str(session['start'], ''));
    final time = start == null
        ? ''
        : '${start.toLocal().hour.toString().padLeft(2, '0')}:'
            '${start.toLocal().minute.toString().padLeft(2, '0')}';
    return Padding(
      padding: const EdgeInsets.only(top: 2),
      child: Material(
        color: const Color(0xFFE3F2FD),
        borderRadius: BorderRadius.circular(4),
        child: InkWell(
          onTap: onTap,
          borderRadius: BorderRadius.circular(4),
          child: Padding(
            padding: const EdgeInsets.all(2),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                if (time.isNotEmpty)
                  Text(
                    time,
                    style: const TextStyle(
                      fontSize: 9,
                      fontWeight: FontWeight.w700,
                      color: Color(0xFF0D47A1),
                    ),
                  ),
                Text(
                  str(session['title'], '名称未設定'),
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: const TextStyle(fontSize: 10, color: Color(0xFF0D47A1)),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

class _AvailabilityEditorSheet extends StatefulWidget {
  const _AvailabilityEditorSheet({
    required this.playerId,
    required this.month,
    required this.initial,
  });

  final String playerId;
  final DateTime month;
  final Map<String, Map<String, String>> initial;

  @override
  State<_AvailabilityEditorSheet> createState() =>
      _AvailabilityEditorSheetState();
}

class _AvailabilityEditorSheetState extends State<_AvailabilityEditorSheet> {
  late Map<String, Map<String, String?>> _draft;
  var _saving = false;

  @override
  void initState() {
    super.initState();
    _draft = {};
    final days = DateTime(widget.month.year, widget.month.month + 1, 0).day;
    for (var day = 1; day <= days; day++) {
      final key = ymd(DateTime(widget.month.year, widget.month.month, day));
      final src = widget.initial[key] ?? const {};
      _draft[key] = {
        'afternoon': src['afternoon'],
        'night': src['night'],
      };
    }
  }

  void _cycle(String date, String slot) {
    setState(() {
      final day = _draft.putIfAbsent(date, () => {});
      day[slot] = cycleAvailabilityStatus(day[slot]);
    });
  }

  List<Map<String, dynamic>> _collectChanges() {
    final changes = <Map<String, dynamic>>[];
    for (final entry in _draft.entries) {
      final date = entry.key;
      final initialDay = widget.initial[date] ?? const <String, String>{};
      for (final slot in availabilitySlots) {
        final next = entry.value[slot];
        final prev = initialDay[slot];
        final nextNorm = (next == null || next.isEmpty) ? 'none' : next;
        final prevNorm = (prev == null || prev.isEmpty) ? 'none' : prev;
        if (nextNorm == prevNorm) continue;
        changes.add({
          'player_id': widget.playerId,
          'target_date': date,
          'time_slot': slot,
          'status': nextNorm,
        });
      }
    }
    return changes;
  }

  Future<void> _save() async {
    final changes = _collectChanges();
    if (changes.isEmpty) {
      Navigator.of(context).pop(false);
      return;
    }
    setState(() => _saving = true);
    try {
      await ApiScope.of(context).upsertPlayerAvailability(changes);
      if (!mounted) return;
      Navigator.of(context).pop(true);
    } catch (e) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text('保存に失敗しました: $e')),
      );
      setState(() => _saving = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final bottom = MediaQuery.of(context).viewInsets.bottom;
    return Padding(
      padding: EdgeInsets.only(bottom: bottom),
      child: DraggableScrollableSheet(
        expand: false,
        initialChildSize: 0.85,
        minChildSize: 0.5,
        maxChildSize: 0.95,
        builder: (context, controller) {
          return Column(
            children: [
              const SizedBox(height: 8),
              Container(
                width: 40,
                height: 4,
                decoration: BoxDecoration(
                  color: FctzsColors.border,
                  borderRadius: BorderRadius.circular(2),
                ),
              ),
              Padding(
                padding: const EdgeInsets.fromLTRB(16, 12, 8, 8),
                child: Row(
                  children: [
                    Expanded(
                      child: Text(
                        '${widget.month.year}年${widget.month.month}月の予定',
                        style: Theme.of(context).textTheme.titleMedium,
                      ),
                    ),
                    TextButton(
                      onPressed: _saving ? null : () => Navigator.pop(context, false),
                      child: const Text('閉じる'),
                    ),
                    FilledButton(
                      onPressed: _saving ? null : _save,
                      child: Text(_saving ? '保存中…' : '保存'),
                    ),
                  ],
                ),
              ),
              const Padding(
                padding: EdgeInsets.symmetric(horizontal: 16),
                child: MutedText('タップで - → ○ → △ → × と切り替わります。- は未入力です。変更分だけ保存します。'),
              ),
              const SizedBox(height: 8),
              Expanded(
                child: ListView.builder(
                  controller: controller,
                  itemCount: _draft.length,
                  itemBuilder: (context, index) {
                    final date = _draft.keys.elementAt(index);
                    final day = _draft[date]!;
                    final parsed = DateTime.tryParse(date);
                    final label = parsed == null
                        ? date
                        : '${parsed.month}/${parsed.day}';
                    return ListTile(
                      title: Text(label),
                      trailing: Row(
                        mainAxisSize: MainAxisSize.min,
                        children: [
                          for (final slot in availabilitySlots) ...[
                            if (slot != availabilitySlots.first)
                              const SizedBox(width: 8),
                            OutlinedButton(
                              onPressed: _saving ? null : () => _cycle(date, slot),
                              child: Text(
                                '${slotLabel(slot)}${statusSymbol(day[slot])}',
                              ),
                            ),
                          ],
                        ],
                      ),
                    );
                  },
                ),
              ),
            ],
          );
        },
      ),
    );
  }
}
