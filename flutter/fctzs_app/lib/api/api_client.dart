// Worker API クライアント（ゲスト GET + 認証付き POST/DELETE）。
import 'dart:convert';

import 'package:http/http.dart' as http;
import 'package:supabase_flutter/supabase_flutter.dart';

import '../auth/player_lookup.dart';

class FctzsApiClient {
  FctzsApiClient({
    String? apiBase,
    http.Client? httpClient,
    this.accessTokenProvider,
  })  : apiBase = (apiBase ??
                const String.fromEnvironment(
                  'API_BASE',
                  defaultValue: 'https://fctzs-trpg.daruji.workers.dev',
                ))
            .replaceAll(RegExp(r'/+$'), ''),
        _http = httpClient ?? http.Client();

  final String apiBase;
  final http.Client _http;
  String? Function()? accessTokenProvider;

  Uri _uri(String path, [Map<String, String>? query]) {
    final normalized = path.startsWith('/') ? path : '/$path';
    return Uri.parse('$apiBase$normalized').replace(queryParameters: query);
  }

  /// 同名クエリキー（例: target_date=gte と lte）が必要なときの生クエリ。
  Uri _uriRaw(String path, String rawQuery) {
    final normalized = path.startsWith('/') ? path : '/$path';
    return Uri.parse('$apiBase$normalized?$rawQuery');
  }

  Map<String, String> _headers({bool authRequired = false}) {
    final headers = <String, String>{
      'Accept': 'application/json',
    };
    final token = accessTokenProvider?.call();
    if (token != null && token.isNotEmpty) {
      headers['Authorization'] = 'Bearer $token';
    } else if (authRequired) {
      throw Exception('この操作にはDiscordログインが必要です');
    }
    return headers;
  }

  Future<dynamic> getJson(
    String path, {
    Map<String, String>? query,
    String? rawQuery,
  }) async {
    final response = await _http.get(
      rawQuery != null ? _uriRaw(path, rawQuery) : _uri(path, query),
      headers: _headers(),
    );
    if (response.statusCode < 200 || response.statusCode >= 300) {
      throw Exception('GET $path failed: ${response.statusCode} ${response.body}');
    }
    return jsonDecode(response.body);
  }

  Future<List<dynamic>> getList(
    String path, {
    Map<String, String>? query,
    String? rawQuery,
  }) async {
    final decoded = await getJson(path, query: query, rawQuery: rawQuery);
    if (decoded is List) return decoded;
    throw Exception('Expected JSON array from $path');
  }

  Future<Map<String, dynamic>?> getFirst(String path, {Map<String, String>? query}) async {
    final list = await getList(path, query: query);
    if (list.isEmpty) return null;
    return Map<String, dynamic>.from(list.first as Map);
  }

  Future<dynamic> postJson(
    String path, {
    required Object body,
    bool authRequired = true,
  }) async {
    final response = await _http.post(
      _uri(path),
      headers: {
        ..._headers(authRequired: authRequired),
        'Content-Type': 'application/json',
      },
      body: jsonEncode(body),
    );
    if (response.statusCode < 200 || response.statusCode >= 300) {
      throw Exception('POST $path failed: ${response.statusCode} ${response.body}');
    }
    if (response.body.isEmpty) return null;
    return jsonDecode(response.body);
  }

  Future<dynamic> patchJson(
    String path, {
    required Object body,
    Map<String, String>? query,
    bool authRequired = true,
  }) async {
    final response = await _http.patch(
      _uri(path, query),
      headers: {
        ..._headers(authRequired: authRequired),
        'Content-Type': 'application/json',
      },
      body: jsonEncode(body),
    );
    if (response.statusCode < 200 || response.statusCode >= 300) {
      throw Exception('PATCH $path failed: ${response.statusCode} ${response.body}');
    }
    if (response.body.isEmpty) return null;
    return jsonDecode(response.body);
  }

  Future<dynamic> deleteJson(
    String path, {
    Map<String, String>? query,
    bool authRequired = true,
  }) async {
    final response = await _http.delete(
      _uri(path, query),
      headers: _headers(authRequired: authRequired),
    );
    if (response.statusCode < 200 || response.statusCode >= 300) {
      throw Exception('DELETE $path failed: ${response.statusCode} ${response.body}');
    }
    if (response.body.isEmpty) return null;
    return jsonDecode(response.body);
  }

  /// ログイン中ユーザーに紐づく players 行（なければ null）。
  Future<Map<String, dynamic>?> fetchMyPlayer(User? user) async {
    if (user == null) return null;
    final players = await fetchPlayers();
    return findPlayerForAuthUser(players, user);
  }

  Future<List<dynamic>> fetchPlayers() => getList('/api/players');

  Future<List<dynamic>> fetchPlayerProfiles() => getList('/api/player_profiles');

  Future<Map<String, dynamic>?> fetchPlayerDetailSummary(String playerId) =>
      getFirst('/api/player_detail_summary', query: {'player_id': playerId});

  Future<Map<String, dynamic>?> fetchPlayerProfile(String playerId) => getFirst(
        '/api/player_profiles',
        query: {
          'player_id': 'eq.$playerId',
          'select': '*',
        },
      );

  Future<Map<String, dynamic>> fetchScheduleMatch({
    required List<String> playerIds,
    required String startDate,
    required String endDate,
  }) async {
    if (playerIds.isEmpty) {
      throw Exception('player_ids required');
    }
    final decoded = await getJson('/api/schedule_match', query: {
      'player_ids': playerIds.join(','),
      'start_date': startDate,
      'end_date': endDate,
    });
    if (decoded is Map<String, dynamic>) return decoded;
    if (decoded is Map) return Map<String, dynamic>.from(decoded);
    throw Exception('Expected object from /api/schedule_match');
  }

  /// 特定日に空いている人（名簿全員 × 昼/夜）。ゲスト閲覧可。
  Future<Map<String, dynamic>> fetchScheduleFree({
    required String date,
  }) async {
    final decoded = await getJson('/api/schedule_free', query: {
      'date': date,
    });
    if (decoded is Map<String, dynamic>) return decoded;
    if (decoded is Map) return Map<String, dynamic>.from(decoded);
    throw Exception('Expected object from /api/schedule_free');
  }

  Future<List<dynamic>> fetchScenarios() async {
    try {
      return await getList('/api/scenario_summary');
    } catch (_) {
      return getList('/api/scenarios');
    }
  }

  Future<Map<String, dynamic>?> fetchScenario(String id) =>
      getFirst('/api/scenarios', query: {'id': id});

  Future<List<dynamic>> fetchRecruitments() async {
    try {
      return await getList('/api/recruitment_list');
    } catch (_) {
      return getList('/api/recruitments');
    }
  }

  Future<Map<String, dynamic>?> fetchRecruitment(String id) async {
    try {
      return await getFirst('/api/recruitment_list', query: {'id': id});
    } catch (_) {
      return getFirst('/api/recruitments', query: {'id': 'eq.$id'});
    }
  }

  Future<List<dynamic>> fetchRecruitmentApplicants(String recruitmentId) => getList(
        '/api/recruitment_applicants',
        query: {
          'recruitment_id': 'eq.$recruitmentId',
          'select': '*',
        },
      );

  Future<List<dynamic>> fetchRuns({
    String? id,
    String? scenarioId,
    String? participantId,
    String? characterId,
    String? keyword,
  }) {
    final query = <String, String>{};
    if (id != null) query['id'] = id;
    if (scenarioId != null) query['scenario_id'] = scenarioId;
    if (participantId != null) query['participant_id'] = participantId;
    if (characterId != null) query['character_id'] = characterId;
    if (keyword != null && keyword.isNotEmpty) query['keyword'] = keyword;
    return getList('/api/runs', query: query.isEmpty ? null : query);
  }

  Future<List<dynamic>> fetchSessions() =>
      getList('/api/sessions');

  Future<List<dynamic>> fetchSessionsForRun(String runId) =>
      getList('/api/sessions/detail', query: {'run_id': runId});

  Future<List<dynamic>> fetchCharacters({
    String? id,
    String? playerId,
    String? scenarioId,
    String? keyword,
  }) {
    final query = <String, String>{};
    if (id != null) query['id'] = id;
    if (playerId != null) query['player_id'] = playerId;
    if (scenarioId != null) query['scenario_id'] = scenarioId;
    if (keyword != null && keyword.isNotEmpty) query['keyword'] = keyword;
    return getList('/api/characters', query: query.isEmpty ? null : query);
  }

  /// キャラ詳細用。巨大ビュー `character_details` は使わず分割 GET で組み立てる。
  Future<Map<String, dynamic>?> fetchCharacterDetailBundle(String id) async {
    final character = await getFirst('/api/characters', query: {'id': id});
    if (character == null) return null;

    List<dynamic> attrRows = const [];
    List<dynamic> skillRows = const [];
    List<dynamic> scenarioLinks = const [];
    try {
      attrRows = await getList(
        '/api/character_attributes',
        query: {'character_id': id},
      );
    } catch (_) {}
    try {
      skillRows = await getList(
        '/api/character_skill_list',
        query: {'character_id': id},
      );
    } catch (_) {}
    try {
      scenarioLinks = await getList(
        '/api/character_scenarios',
        query: {'character_id': id},
      );
    } catch (_) {}

    final attributes = <String, dynamic>{};
    for (final row in attrRows) {
      if (row is! Map) continue;
      final key = row['key']?.toString();
      if (key == null || key.isEmpty) continue;
      attributes[key] = row['value_int'] ?? row['value_emotion'];
    }

    final scenarioIds = <String>{};
    for (final row in scenarioLinks) {
      if (row is! Map) continue;
      final sid = row['scenario_id']?.toString();
      if (sid != null && sid.isNotEmpty) scenarioIds.add(sid);
    }

    var scenarios = <dynamic>[];
    if (scenarioIds.isNotEmpty) {
      try {
        scenarios = await getList(
          '/api/scenarios',
          query: {'ids': scenarioIds.join(',')},
        );
      } catch (_) {}
    }

    final out = Map<String, dynamic>.from(character);
    out['attributes'] = attributes;
    out['skills'] = skillRows;
    out['scenarios'] = scenarios;
    final nestedPlayers = character['players'];
    if (nestedPlayers is Map && nestedPlayers['player_name'] != null) {
      out['player_name'] = nestedPlayers['player_name'];
    }
    return out;
  }

  Future<List<dynamic>> fetchRecentComments() async {
    try {
      return await getList('/api/comments/recent/with_names');
    } catch (_) {
      return getList('/api/comments/recent');
    }
  }

  /// トップ向け新着感想。ネタバレ本文は `body == null`。ゲスト可。
  Future<List<dynamic>> fetchRecentImpressions({int limit = 5}) async {
    final decoded = await getJson('/api/impressions/recent', query: {
      'limit': '$limit',
    });
    if (decoded is Map && decoded['items'] is List) {
      return decoded['items'] as List<dynamic>;
    }
    if (decoded is List) return decoded;
    throw Exception('Expected items from /api/impressions/recent');
  }

  Future<List<dynamic>> fetchImpressionsFeed({
    String? scenarioId,
    String? authorPlayerId,
    int limit = 50,
  }) async {
    final query = <String, String>{'limit': '$limit'};
    if (scenarioId != null && scenarioId.isNotEmpty) {
      query['scenario_id'] = scenarioId;
    }
    if (authorPlayerId != null && authorPlayerId.isNotEmpty) {
      query['author_player_id'] = authorPlayerId;
    }
    final decoded = await getJson('/api/impressions/feed', query: query);
    if (decoded is Map && decoded['items'] is List) {
      return decoded['items'] as List<dynamic>;
    }
    throw Exception('Expected items from /api/impressions/feed');
  }

  Future<void> postImpression({
    required String body,
    String? runId,
    String? scenarioId,
    bool isSpoiler = true,
  }) async {
    final payload = <String, dynamic>{
      'body': body,
      'is_spoiler': isSpoiler,
    };
    if (runId != null && runId.isNotEmpty) {
      payload['run_id'] = runId;
    } else if (scenarioId != null && scenarioId.isNotEmpty) {
      payload['scenario_id'] = scenarioId;
    }
    await postJson('/api/impressions', body: payload);
  }

  Future<List<dynamic>> fetchPosts({int limit = 50}) =>
      getList('/api/posts', query: {'limit': '$limit'});

  Future<void> postBbs({
    required String characterId,
    required String author,
    required String body,
  }) async {
    await postJson('/api/posts', body: {
      'character_id': characterId,
      'author': author,
      'body': body,
    });
  }

  Future<void> patchSessionNotes({
    required String sessionId,
    required String? notes,
  }) async {
    await patchJson(
      '/api/sessions',
      query: {'id': 'eq.$sessionId'},
      body: {'notes': notes},
    );
  }

  Future<void> closeRecruitment(String recruitmentId) async {
    await patchJson(
      '/api/recruitments',
      query: {'id': 'eq.$recruitmentId'},
      body: {'status': 'closed'},
    );
  }

  Future<void> extendRecruitment({
    required String recruitmentId,
    required String deadlineIso,
    required bool reopen,
  }) async {
    final body = <String, dynamic>{'deadline': deadlineIso};
    if (reopen) body['status'] = 'open';
    await patchJson(
      '/api/recruitments',
      query: {'id': 'eq.$recruitmentId'},
      body: body,
    );
  }

  Future<void> drawRecruitment(String recruitmentId) async {
    await postJson('/api/recruitments/draw', body: {
      'recruitment_id': recruitmentId,
    });
  }

  Future<void> deleteRecruitment(String recruitmentId) async {
    await deleteJson('/api/recruitments', query: {'id': 'eq.$recruitmentId'});
  }

  Future<List<dynamic>> fetchComments({
    required String targetType,
    required String targetId,
  }) =>
      getList('/api/comments', query: {
        'target_type': targetType,
        'target_id': targetId,
      });

  /// Web `Utils.apiPost('comments', …)` 相当。author は Worker 側で上書きされうる。
  Future<void> postComment({
    required String targetType,
    required String targetId,
    required String author,
    required String body,
    String? userId,
  }) async {
    final payload = <String, dynamic>{
      'target_type': targetType,
      'target_id': targetId,
      'author': author,
      'body': body,
    };
    if (userId != null && userId.isNotEmpty) {
      payload['user_id'] = userId;
    }
    await postJson('/api/comments', body: payload);
  }

  Future<Map<String, dynamic>> fetchScenarioInterests(String scenarioId) async {
    final decoded = await getJson(
      '/api/scenario_interests',
      query: {'scenario_id': scenarioId},
    );
    if (decoded is Map<String, dynamic>) return decoded;
    if (decoded is Map) return Map<String, dynamic>.from(decoded);
    throw Exception('Expected object from /api/scenario_interests');
  }

  /// 気になる ON。レスポンス: `{ interested, count, notified }`
  Future<Map<String, dynamic>> setScenarioInterest(String scenarioId) async {
    final decoded = await postJson(
      '/api/scenario_interests',
      body: {'scenario_id': scenarioId},
    );
    if (decoded is Map<String, dynamic>) return decoded;
    if (decoded is Map) return Map<String, dynamic>.from(decoded);
    throw Exception('Expected object from POST /api/scenario_interests');
  }

  /// 気になる OFF。
  Future<Map<String, dynamic>> clearScenarioInterest(String scenarioId) async {
    final decoded = await deleteJson(
      '/api/scenario_interests',
      query: {'scenario_id': scenarioId},
    );
    if (decoded is Map<String, dynamic>) return decoded;
    if (decoded is Map) return Map<String, dynamic>.from(decoded);
    throw Exception('Expected object from DELETE /api/scenario_interests');
  }

  Future<void> applyRecruitment(String recruitmentId) async {
    await postJson(
      '/api/recruitment_applicants',
      body: [
        {'recruitment_id': recruitmentId},
      ],
    );
  }

  Future<void> cancelRecruitmentApplication({
    required String recruitmentId,
    required String playerId,
  }) async {
    await deleteJson(
      '/api/recruitment_applicants',
      query: {
        'recruitment_id': 'eq.$recruitmentId',
        'player_id': 'eq.$playerId',
      },
    );
  }

  /// 月範囲の予定。Web `fetchPlayerAvailabilities` 相当。
  Future<List<Map<String, dynamic>>> fetchPlayerAvailabilities({
    required String playerId,
    required int year,
    required int month,
  }) async {
    final start = DateTime(year, month, 1);
    final end = DateTime(year, month + 1, 0);
    String two(int n) => n.toString().padLeft(2, '0');
    final startYmd = '${start.year}-${two(start.month)}-${two(start.day)}';
    final endYmd = '${end.year}-${two(end.month)}-${two(end.day)}';
    final raw =
        'select=*&player_id=eq.${Uri.encodeComponent(playerId)}'
        '&target_date=gte.$startYmd&target_date=lte.$endYmd';
    final list = await getList('/api/player_availability', rawQuery: raw);
    return list.map((e) => Map<String, dynamic>.from(e as Map)).toList();
  }

  /// 予定 Upsert（変更分のみ）。要ログイン＋ players 連携。
  Future<void> upsertPlayerAvailability(List<Map<String, dynamic>> rows) async {
    if (rows.isEmpty) return;
    await postJson('/api/player_availability', body: rows);
  }
}
