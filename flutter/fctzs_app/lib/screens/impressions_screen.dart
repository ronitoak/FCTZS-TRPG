import 'package:flutter/material.dart';

import '../auth/auth_controller.dart';
import '../theme/app_theme.dart';
import '../widgets/common.dart';

class ImpressionsScreen extends StatefulWidget {
  const ImpressionsScreen({super.key, this.initialScenarioId});

  final String? initialScenarioId;

  @override
  State<ImpressionsScreen> createState() => _ImpressionsScreenState();
}

class _ImpressionsScreenState extends State<ImpressionsScreen> {
  final _body = TextEditingController();
  late Future<_ImpressionOptions> _optionsFuture;
  Future<List<Map<String, dynamic>>>? _listFuture;
  String? _scenarioId;
  String? _authorId;
  String? _runId;
  var _spoiler = true;
  var _posting = false;
  var _ready = false;
  final _revealed = <String>{};

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    if (_ready) return;
    _ready = true;
    _scenarioId = widget.initialScenarioId;
    _optionsFuture = _loadOptions();
  }

  @override
  void dispose() {
    _body.dispose();
    super.dispose();
  }

  Future<_ImpressionOptions> _loadOptions() async {
    final api = ApiScope.of(context);
    List<dynamic> scenarios = const [];
    List<dynamic> players = const [];
    try {
      scenarios = await api.fetchScenarios();
    } catch (_) {}
    try {
      players = await api.fetchPlayers();
    } catch (_) {}
    final scenarioMaps = scenarios
        .map((e) => Map<String, dynamic>.from(e as Map))
        .toList()
      ..sort((a, b) => str(a['title']).compareTo(str(b['title'])));
    final playerMaps = players.map((e) => Map<String, dynamic>.from(e as Map)).toList()
      ..sort((a, b) => str(a['player_name']).compareTo(str(b['player_name'])));
    _listFuture = _loadList();
    return _ImpressionOptions(scenarios: scenarioMaps, players: playerMaps);
  }

  Future<List<Map<String, dynamic>>> _loadList() async {
    final rows = await ApiScope.of(context).fetchImpressionsFeed(
      scenarioId: _scenarioId,
      authorPlayerId: _authorId,
    );
    return rows.map((e) => Map<String, dynamic>.from(e as Map)).toList();
  }

  Future<List<Map<String, dynamic>>> _loadRuns(String? scenarioId) async {
    if (scenarioId == null || scenarioId.isEmpty) return const [];
    final rows = await ApiScope.of(context).fetchRuns(scenarioId: scenarioId);
    return rows.map((e) => Map<String, dynamic>.from(e as Map)).toList();
  }

  Future<void> _reload() async {
    final next = _loadList();
    setState(() => _listFuture = next);
    await next;
  }

  bool _isSpoiler(Map<String, dynamic> item) {
    final value = item['is_spoiler'];
    return value != false && value != 'false';
  }

  Future<void> _submit() async {
    final text = _body.text.trim();
    final scenarioId = _scenarioId;
    if (scenarioId == null || scenarioId.isEmpty) {
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('シナリオを選んでください')),
      );
      return;
    }
    if (text.isEmpty) {
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('本文は必須です')),
      );
      return;
    }
    if (!_spoiler) {
      final ok = await showDialog<bool>(
        context: context,
        builder: (ctx) => AlertDialog(
          title: const Text('ネタバレ無し'),
          content: const Text('ネタバレ無しとして投稿します。本当によろしいですか？'),
          actions: [
            TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('やめる')),
            FilledButton(onPressed: () => Navigator.pop(ctx, true), child: const Text('投稿する')),
          ],
        ),
      );
      if (ok != true || !mounted) return;
    }
    setState(() => _posting = true);
    try {
      await ApiScope.of(context).postImpression(
        body: text,
        runId: _runId,
        scenarioId: scenarioId,
        isSpoiler: _spoiler,
      );
      _body.clear();
      _spoiler = true;
      await _reload();
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(content: Text('感想を投稿しました')),
        );
      }
    } catch (e) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text('投稿に失敗しました: $e')),
        );
      }
    } finally {
      if (mounted) setState(() => _posting = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final auth = AuthScope.of(context);
    return Scaffold(
      backgroundColor: FctzsColors.bg,
      appBar: AppBar(title: const Text('感想')),
      body: FutureBuilder<_ImpressionOptions>(
        future: _optionsFuture,
        builder: (context, snap) {
          if (snap.connectionState != ConnectionState.done) {
            return const Center(child: CircularProgressIndicator());
          }
          if (snap.hasError || snap.data == null) {
            return const Center(child: Text('読み込みに失敗しました'));
          }
          final options = snap.data!;
          return RefreshIndicator(
            onRefresh: _reload,
            child: ListView(
              physics: const AlwaysScrollableScrollPhysics(),
              padding: const EdgeInsets.only(bottom: 24),
              children: [
                Padding(
                  padding: const EdgeInsets.fromLTRB(16, 12, 16, 0),
                  child: DropdownButtonFormField<String?>(
                    initialValue: _scenarioId,
                    decoration: const InputDecoration(labelText: 'シナリオ'),
                    items: [
                      const DropdownMenuItem<String?>(value: null, child: Text('すべて')),
                      ...options.scenarios.map(
                        (s) => DropdownMenuItem<String?>(
                          value: str(s['id']),
                          child: Text(str(s['title'], s['id'])),
                        ),
                      ),
                    ],
                    onChanged: (value) {
                      setState(() {
                        _scenarioId = value;
                        _runId = null;
                      });
                      _reload();
                    },
                  ),
                ),
                Padding(
                  padding: const EdgeInsets.fromLTRB(16, 8, 16, 0),
                  child: DropdownButtonFormField<String?>(
                    initialValue: _authorId,
                    decoration: const InputDecoration(labelText: '投稿者'),
                    items: [
                      const DropdownMenuItem<String?>(value: null, child: Text('すべて')),
                      ...options.players.map(
                        (p) => DropdownMenuItem<String?>(
                          value: str(p['player_id']),
                          child: Text(str(p['player_name'], p['player_id'])),
                        ),
                      ),
                    ],
                    onChanged: (value) {
                      setState(() => _authorId = value);
                      _reload();
                    },
                  ),
                ),
                const SectionTitle('投稿'),
                if (!auth.isSignedIn)
                  const Padding(
                    padding: EdgeInsets.symmetric(horizontal: 16),
                    child: MutedText('感想の投稿には Discord ログインと名簿連携が必要です。閲覧はログインなしでできます。'),
                  )
                else
                  Padding(
                    padding: const EdgeInsets.symmetric(horizontal: 16),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.stretch,
                      children: [
                        FutureBuilder<List<Map<String, dynamic>>>(
                          future: _loadRuns(_scenarioId),
                          builder: (context, runSnap) {
                            final runs = runSnap.data ?? const <Map<String, dynamic>>[];
                            return DropdownButtonFormField<String?>(
                              initialValue: _runId,
                              decoration: const InputDecoration(labelText: '対象の卓'),
                              items: [
                                const DropdownMenuItem<String?>(
                                  value: null,
                                  child: Text('卓なし（部活外・シナリオ全体）'),
                                ),
                                ...runs.map(
                                  (r) => DropdownMenuItem<String?>(
                                    value: str(r['id']),
                                    child: Text(str(r['title'], r['id'])),
                                  ),
                                ),
                              ],
                              onChanged: _scenarioId == null
                                  ? null
                                  : (value) => setState(() => _runId = value),
                            );
                          },
                        ),
                        const SizedBox(height: 8),
                        TextField(
                          controller: _body,
                          maxLength: 4000,
                          minLines: 3,
                          maxLines: 6,
                          decoration: const InputDecoration(
                            labelText: '本文',
                            hintText: 'プレイの感想など',
                          ),
                        ),
                        CheckboxListTile(
                          contentPadding: EdgeInsets.zero,
                          value: _spoiler,
                          onChanged: (value) => setState(() => _spoiler = value ?? true),
                          title: const Text('ネタバレを含む（タップするまで本文を隠す）'),
                          controlAffinity: ListTileControlAffinity.leading,
                        ),
                        FilledButton(
                          onPressed: _posting ? null : _submit,
                          child: Text(_posting ? '投稿中…' : '感想を投稿'),
                        ),
                      ],
                    ),
                  ),
                const SectionTitle('一覧'),
                FutureBuilder<List<Map<String, dynamic>>>(
                  future: _listFuture,
                  builder: (context, listSnap) {
                    if (listSnap.connectionState != ConnectionState.done) {
                      return const Padding(
                        padding: EdgeInsets.all(24),
                        child: Center(child: CircularProgressIndicator()),
                      );
                    }
                    if (listSnap.hasError) {
                      return Padding(
                        padding: const EdgeInsets.symmetric(horizontal: 16),
                        child: Text('読み込みに失敗しました: ${listSnap.error}'),
                      );
                    }
                    final items = listSnap.data ?? const [];
                    if (items.isEmpty) {
                      return const Padding(
                        padding: EdgeInsets.symmetric(horizontal: 16),
                        child: MutedText('まだ感想はありません'),
                      );
                    }
                    return Column(
                      children: items.map((item) {
                        final id = str(item['id']);
                        final spoiler = _isSpoiler(item);
                        final shown = !spoiler || _revealed.contains(id);
                        final scope = item['run_title'] != null
                            ? '卓: ${str(item['run_title'])}'
                            : (item['run_id'] == null ? '卓なし' : '卓: ${str(item['run_id'])}');
                        return Padding(
                          padding: const EdgeInsets.fromLTRB(12, 0, 12, 10),
                          child: EntityCard(
                            title: '${str(item['scenario_title'], item['scenario_id'])} / $scope',
                            subtitle: shown
                                ? '${str(item['author'])} · ${formatDateTime(item['created_at'])}\n${str(item['body'], '')}'
                                : '${str(item['author'])} · ${formatDateTime(item['created_at'])}\nネタバレを含む感想です',
                            onTap: spoiler && !shown
                                ? () => setState(() => _revealed.add(id))
                                : null,
                          ),
                        );
                      }).toList(),
                    );
                  },
                ),
              ],
            ),
          );
        },
      ),
    );
  }
}

class _ImpressionOptions {
  _ImpressionOptions({required this.scenarios, required this.players});

  final List<Map<String, dynamic>> scenarios;
  final List<Map<String, dynamic>> players;
}
