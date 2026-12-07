import 'package:flutter/material.dart';

import '../auth/auth_controller.dart';
import '../auth/player_lookup.dart';
import '../media/image_urls.dart';
import '../theme/app_theme.dart';
import '../widgets/common.dart';

class BbsScreen extends StatefulWidget {
  const BbsScreen({super.key});

  @override
  State<BbsScreen> createState() => _BbsScreenState();
}

class _BbsScreenState extends State<BbsScreen> {
  final _body = TextEditingController();
  late Future<_BbsBundle> _future;
  var _ready = false;
  String? _characterId;
  var _posting = false;

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    if (_ready) return;
    _ready = true;
    _future = _load();
  }

  @override
  void dispose() {
    _body.dispose();
    super.dispose();
  }

  Future<_BbsBundle> _load() async {
    final api = ApiScope.of(context);
    final auth = AuthScope.of(context);
    final posts = await api.fetchPosts();
    final characters = await api.fetchCharacters();
    final players = await api.fetchPlayers();
    String? myPlayerId;
    if (auth.isSignedIn) {
      final me = findPlayerForAuthUser(players, auth.user);
      final id = me?['player_id']?.toString().trim();
      if (id != null && id.isNotEmpty) myPlayerId = id;
    }
    final charMaps = characters.map((e) => Map<String, dynamic>.from(e as Map)).toList();
    final mine = myPlayerId == null
        ? <Map<String, dynamic>>[]
        : charMaps.where((c) => c['player_id']?.toString() == myPlayerId).toList();
    return _BbsBundle(
      posts: posts.map((e) => Map<String, dynamic>.from(e as Map)).toList(),
      characters: charMaps,
      mine: mine,
      myPlayerId: myPlayerId,
    );
  }

  Future<void> _reload() async {
    final next = _load();
    setState(() => _future = next);
    await next;
  }

  Future<void> _submit(_BbsBundle data) async {
    final text = _body.text.trim();
    final charId = _characterId;
    if (charId == null || charId.isEmpty || text.isEmpty) {
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('キャラクターと本文を入力してください')),
      );
      return;
    }
    final character = data.mine.cast<Map<String, dynamic>?>().firstWhere(
          (c) => c?['id']?.toString() == charId,
          orElse: () => null,
        );
    if (character == null) return;
    setState(() => _posting = true);
    try {
      await ApiScope.of(context).postBbs(
        characterId: charId,
        author: str(character['name']),
        body: text,
      );
      _body.clear();
      await _reload();
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(content: Text('投稿しました')),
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
      appBar: AppBar(title: const Text('なりチャ')),
      body: AsyncBody<_BbsBundle>(
        future: _future,
        onRefresh: _reload,
        builder: (context, data) {
          return RefreshIndicator(
            onRefresh: _reload,
            child: ListView(
              physics: const AlwaysScrollableScrollPhysics(),
              padding: const EdgeInsets.only(bottom: 24),
              children: [
                const SectionTitle('投稿'),
                if (!auth.isSignedIn)
                  const Padding(
                    padding: EdgeInsets.symmetric(horizontal: 16),
                    child: MutedText('投稿するには Discord ログインが必要です。'),
                  )
                else if (data.myPlayerId == null)
                  const Padding(
                    padding: EdgeInsets.symmetric(horizontal: 16),
                    child: MutedText('プレイヤー名簿との連携がありません。'),
                  )
                else if (data.mine.isEmpty)
                  const Padding(
                    padding: EdgeInsets.symmetric(horizontal: 16),
                    child: MutedText('自分のキャラクターがありません。'),
                  )
                else
                  Padding(
                    padding: const EdgeInsets.symmetric(horizontal: 16),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.stretch,
                      children: [
                        DropdownButtonFormField<String>(
                          initialValue: _characterId,
                          decoration: const InputDecoration(labelText: 'キャラクター'),
                          items: data.mine
                              .map(
                                (c) => DropdownMenuItem(
                                  value: str(c['id']),
                                  child: Text(str(c['name'])),
                                ),
                              )
                              .toList(),
                          onChanged: (value) => setState(() => _characterId = value),
                        ),
                        const SizedBox(height: 8),
                        TextField(
                          controller: _body,
                          minLines: 2,
                          maxLines: 6,
                          decoration: const InputDecoration(labelText: '本文'),
                        ),
                        const SizedBox(height: 8),
                        FilledButton(
                          onPressed: _posting ? null : () => _submit(data),
                          child: Text(_posting ? '送信中…' : '投稿する'),
                        ),
                      ],
                    ),
                  ),
                const SectionTitle('タイムライン'),
                if (data.posts.isEmpty)
                  const Padding(
                    padding: EdgeInsets.symmetric(horizontal: 16),
                    child: MutedText('まだ投稿がありません。'),
                  )
                else
                  ...data.posts.map((p) {
                    final charId = p['character_id']?.toString();
                    Map<String, dynamic>? matched;
                    for (final c in data.characters) {
                      if (c['id']?.toString() == charId) {
                        matched = c;
                        break;
                      }
                    }
                    final image = FctzsImages.absoluteUrl(matched?['image_url']) ??
                        FctzsImages.characterDefault;
                    return ListTile(
                      leading: CircleAvatar(
                        backgroundImage: NetworkImage(image),
                      ),
                      title: Text(str(p['author'])),
                      subtitle: Text(
                        '${formatDateTime(p['created_at'])}\n${str(p['body'], '')}',
                      ),
                      isThreeLine: true,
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

class _BbsBundle {
  _BbsBundle({
    required this.posts,
    required this.characters,
    required this.mine,
    required this.myPlayerId,
  });

  final List<Map<String, dynamic>> posts;
  final List<Map<String, dynamic>> characters;
  final List<Map<String, dynamic>> mine;
  final String? myPlayerId;
}
