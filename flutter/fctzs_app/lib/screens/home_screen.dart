import 'package:flutter/material.dart';

import '../auth/auth_controller.dart';
import '../media/image_urls.dart';
import '../theme/app_theme.dart';
import '../util/style_match.dart';
import '../widgets/common.dart';
import '../widgets/my_availability_calendar.dart';
import 'bbs_screen.dart';
import 'impressions_screen.dart';
import 'player_detail_screen.dart';
import 'run_detail_screen.dart';
import 'scenario_detail_screen.dart';

class HomeScreen extends StatefulWidget {
  const HomeScreen({super.key});

  @override
  State<HomeScreen> createState() => _HomeScreenState();
}

class _HomeBundle {
  _HomeBundle({
    required this.signedIn,
    required this.myPlayerId,
    required this.mySessions,
    required this.upcoming,
    required this.ongoingRuns,
    required this.comments,
    required this.impressions,
    required this.scenarioImages,
  });

  final bool signedIn;
  final String? myPlayerId;
  final List<Map<String, dynamic>> mySessions;
  final List<Map<String, dynamic>> upcoming;
  final List<Map<String, dynamic>> ongoingRuns;
  final List<Map<String, dynamic>> comments;
  final List<Map<String, dynamic>> impressions;
  final Map<String, String?> scenarioImages;
}

bool _isSpoiler(Map<String, dynamic> item) {
  final value = item['is_spoiler'];
  return value != false && value != 'false';
}

String _named(dynamic value) {
  final text = str(value, '');
  return text.isEmpty || text == '—' ? '' : text;
}

/// セッション名（Part1 など）は卓の中での回の識別名なので、卓名とセットで出す。
String upcomingScheduleTitle(Map<String, dynamic> session) {
  final sessionTitle = _named(session['title']);
  final runTitle = _named(session['run_title']);
  if (sessionTitle.isNotEmpty && runTitle.isNotEmpty && sessionTitle != runTitle) {
    return '$runTitle（$sessionTitle）';
  }
  if (runTitle.isNotEmpty) return runTitle;
  if (sessionTitle.isNotEmpty) return sessionTitle;
  return '無題セッション';
}

class _HomeScreenState extends State<HomeScreen> {
  late Future<_HomeBundle> _future;
  var _ready = false;
  String? _authKey;

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    final auth = AuthScope.of(context);
    final key = '${auth.isSignedIn}:${auth.user?.id ?? ''}';
    if (!_ready) {
      _ready = true;
      _authKey = key;
      _future = _load();
      return;
    }
    if (_authKey != key) {
      _authKey = key;
      _future = _load();
    }
  }

  Future<_HomeBundle> _load() async {
    final api = ApiScope.of(context);
    final auth = AuthScope.of(context);

    List<dynamic> sessions = const [];
    List<dynamic> runsRaw = const [];
    List<dynamic> scenariosRaw = const [];
    List<dynamic> comments = const [];
    List<dynamic> impressions = const [];
    try {
      sessions = await api.fetchSessions();
    } catch (_) {}
    try {
      runsRaw = await api.fetchRuns();
    } catch (_) {}
    try {
      scenariosRaw = await api.fetchScenarios();
    } catch (_) {}
    try {
      comments = await api.fetchRecentComments();
    } catch (_) {}
    try {
      impressions = await api.fetchRecentImpressions();
    } catch (_) {}

    final runs = runsRaw.map((e) => Map<String, dynamic>.from(e as Map)).toList();
    final sessionMaps =
        sessions.map((e) => Map<String, dynamic>.from(e as Map)).toList();
    final runsById = {
      for (final run in runs)
        if (run['id'] != null) run['id'].toString(): run,
    };

    final now = DateTime.now();
    final upcoming = sessionMaps.where((s) {
      final start = DateTime.tryParse(str(s['start'], ''));
      final status = str(s['status'], '').toLowerCase();
      if (start == null) return false;
      return start.isAfter(now.subtract(const Duration(hours: 6))) &&
          status != 'done' &&
          status != 'cancelled';
    }).map((s) {
      final runTitle = runsById[s['run_id']?.toString()]?['title'];
      return {
        ...s,
        'run_title': ?runTitle,
      };
    }).toList()
      ..sort((a, b) => str(a['start']).compareTo(str(b['start'])));

    final ongoing = runs
        .where((r) => str(r['status'], '').toLowerCase() == 'active')
        .toList();

    String? myPlayerId;
    if (auth.isSignedIn) {
      try {
        final me = await api.fetchMyPlayer(auth.user);
        final pid = me?['player_id']?.toString();
        if (pid != null && pid.isNotEmpty) myPlayerId = pid;
      } catch (_) {}
    }

    final mySessions = <Map<String, dynamic>>[];
    if (myPlayerId != null) {
      final myRunIds = runs
          .where((run) => runIncludesPlayer(run, myPlayerId!))
          .map((run) => run['id']?.toString())
          .whereType<String>()
          .toSet();
      for (final session in sessionMaps) {
        final runId = session['run_id']?.toString() ?? '';
        if (!myRunIds.contains(runId)) continue;
        final runTitle = runsById[runId]?['title'];
        mySessions.add({
          ...session,
          'run_title': ?runTitle,
          'title': upcomingScheduleTitle({
            ...session,
            'run_title': ?runTitle,
          }),
        });
      }
    }

    return _HomeBundle(
      signedIn: auth.isSignedIn,
      myPlayerId: myPlayerId,
      mySessions: mySessions,
      upcoming: upcoming.take(12).toList(),
      ongoingRuns: ongoing.take(12).toList(),
      comments: comments
          .map((e) => Map<String, dynamic>.from(e as Map))
          .take(5)
          .toList(),
      impressions: impressions
          .map((e) => Map<String, dynamic>.from(e as Map))
          .take(5)
          .toList(),
      scenarioImages: FctzsImages.scenarioImageMap(scenariosRaw),
    );
  }

  Future<void> _refresh() async {
    final next = _load();
    setState(() => _future = next);
    await next;
  }

  void _openImpressions(BuildContext context, {String? scenarioId}) {
    Navigator.of(context).push(
      MaterialPageRoute(
        builder: (_) => ImpressionsScreen(initialScenarioId: scenarioId),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final api = ApiScope.of(context);
    final auth = AuthScope.of(context);
    return Scaffold(
      backgroundColor: FctzsColors.bg,
      appBar: AppBar(
        title: const Text('FCTZS TRPG部'),
        actions: [
          IconButton(
            tooltip: '感想',
            icon: const Icon(Icons.rate_review_outlined),
            onPressed: () => _openImpressions(context),
          ),
          IconButton(
            tooltip: 'なりチャ',
            icon: const Icon(Icons.forum_outlined),
            onPressed: () => Navigator.of(context).push(
              MaterialPageRoute(builder: (_) => const BbsScreen()),
            ),
          ),
          if (auth.isSignedIn)
            PopupMenuButton<String>(
              tooltip: auth.displayName,
              onSelected: (value) async {
                if (value == 'logout') {
                  await auth.signOut();
                  if (mounted) await _refresh();
                }
              },
              itemBuilder: (_) => const [
                PopupMenuItem(value: 'logout', child: Text('ログアウト')),
              ],
              child: Padding(
                padding: const EdgeInsets.symmetric(horizontal: 8),
                child: Center(
                  child: Text(
                    auth.displayName,
                    style: const TextStyle(fontSize: 13),
                    overflow: TextOverflow.ellipsis,
                  ),
                ),
              ),
            )
          else
            TextButton(
              onPressed: () async {
                try {
                  await auth.signInWithDiscord();
                } catch (e) {
                  if (!context.mounted) return;
                  ScaffoldMessenger.of(context).showSnackBar(
                    SnackBar(content: Text('ログイン開始に失敗しました: $e')),
                  );
                }
              },
              child: const Text('ログイン'),
            ),
        ],
        bottom: PreferredSize(
          preferredSize: const Size.fromHeight(28),
          child: Padding(
            padding: const EdgeInsets.fromLTRB(16, 0, 16, 8),
            child: Align(
              alignment: Alignment.centerLeft,
              child: Text(
                'API: ${api.apiBase}',
                style: const TextStyle(color: FctzsColors.textMuted, fontSize: 12),
                overflow: TextOverflow.ellipsis,
              ),
            ),
          ),
        ),
      ),
      body: AsyncBody<_HomeBundle>(
        future: _future,
        onRefresh: _refresh,
        builder: (context, data) {
          return RefreshIndicator(
            onRefresh: _refresh,
            child: ListView(
              physics: const AlwaysScrollableScrollPhysics(),
              padding: const EdgeInsets.only(bottom: 24),
              children: [
                if (data.signedIn && data.myPlayerId != null)
                  MyAvailabilityCalendar(
                    playerId: data.myPlayerId!,
                    sessions: data.mySessions,
                    onSessionTap: (runId) => Navigator.of(context).push(
                      MaterialPageRoute(
                        builder: (_) => RunDetailScreen(runId: runId),
                      ),
                    ),
                  ),
                const SectionTitle('直近の予定'),
                if (data.upcoming.isEmpty)
                  const Padding(
                    padding: EdgeInsets.symmetric(horizontal: 16),
                    child: MutedText('予定なし'),
                  )
                else
                  ...data.upcoming.map((s) {
                    final runId = str(s['run_id'], '');
                    return Padding(
                      padding: const EdgeInsets.fromLTRB(12, 0, 12, 10),
                      child: EntityCard(
                        title: upcomingScheduleTitle(s),
                        subtitle: formatDateTime(s['start']),
                        badge: StatusBadge(str(s['status'])),
                        onTap: runId == '—'
                            ? null
                            : () => Navigator.of(context).push(
                                  MaterialPageRoute(
                                    builder: (_) => RunDetailScreen(runId: runId),
                                  ),
                                ),
                      ),
                    );
                  }),
                const SectionTitle('進行中のセッション'),
                if (data.ongoingRuns.isEmpty)
                  const Padding(
                    padding: EdgeInsets.symmetric(horizontal: 16),
                    child: MutedText('進行中なし'),
                  )
                else
                  ...data.ongoingRuns.map((r) {
                    return Padding(
                      padding: const EdgeInsets.fromLTRB(12, 0, 12, 10),
                      child: EntityCard(
                        title: str(r['title'], r['id']),
                        subtitle: 'GM: ${str(r['gm_name'])}',
                        badge: StatusBadge(str(r['status'])),
                        showCover: true,
                        imageUrl: FctzsImages.coverForRun(r, data.scenarioImages),
                        imageHeight: 120,
                        onTap: () => Navigator.of(context).push(
                          MaterialPageRoute(
                            builder: (_) => RunDetailScreen(runId: str(r['id'])),
                          ),
                        ),
                      ),
                    );
                  }),
                const SectionTitle('最近のコメント'),
                if (data.comments.isEmpty)
                  const Padding(
                    padding: EdgeInsets.symmetric(horizontal: 16),
                    child: MutedText('コメントなし'),
                  )
                else
                  ...data.comments.map((c) {
                    final type = str(c['target_type']);
                    final id = str(c['target_id']);
                    return Padding(
                      padding: const EdgeInsets.fromLTRB(12, 0, 12, 10),
                      child: EntityCard(
                        title: str(c['body']),
                        subtitle:
                            '${str(c['author'])} → ${str(c['target_name'], id)} ($type)\n${formatDateTime(c['created_at'])}',
                        onTap: () {
                          if (type == 'player') {
                            Navigator.of(context).push(
                              MaterialPageRoute(
                                builder: (_) => PlayerDetailScreen(playerId: id),
                              ),
                            );
                          } else if (type == 'scenario') {
                            Navigator.of(context).push(
                              MaterialPageRoute(
                                builder: (_) => ScenarioDetailScreen(scenarioId: id),
                              ),
                            );
                          } else if (type == 'run' || type == 'session') {
                            Navigator.of(context).push(
                              MaterialPageRoute(
                                builder: (_) => RunDetailScreen(runId: id),
                              ),
                            );
                          }
                        },
                      ),
                    );
                  }),
                Row(
                  children: [
                    const Expanded(child: SectionTitle('新着感想')),
                    TextButton(
                      onPressed: () => _openImpressions(context),
                      child: const Text('一覧'),
                    ),
                  ],
                ),
                if (data.impressions.isEmpty)
                  const Padding(
                    padding: EdgeInsets.symmetric(horizontal: 16),
                    child: MutedText('まだ感想はありません'),
                  )
                else
                  ...data.impressions.map((item) {
                    final spoiler = _isSpoiler(item);
                    final scenarioId = item['scenario_id']?.toString();
                    return Padding(
                      padding: const EdgeInsets.fromLTRB(12, 0, 12, 10),
                      child: EntityCard(
                        title: str(item['scenario_title'], item['scenario_id']),
                        subtitle: spoiler
                            ? '${str(item['author'])}\nネタバレを含む感想です'
                            : '${str(item['author'])}\n${str(item['body'], '')}',
                        onTap: () => _openImpressions(
                          context,
                          scenarioId: scenarioId == null || scenarioId.isEmpty
                              ? null
                              : scenarioId,
                        ),
                      ),
                    );
                  }),
              ],
            ),
          );
        },
      ),
    );
  }
}
