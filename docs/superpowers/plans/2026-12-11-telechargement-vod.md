# Téléchargement VOD hors ligne : plan de réalisation

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Sélectionner des films et des épisodes dans Dispatcharr, les télécharger sur le Mac hôte et les lire hors ligne dans VLC.

**Architecture:** Une application Django `apps/downloads` (modèle, moteur de transfert, tâche Celery, API) qui réutilise la sélection de source et la réservation de connexion du proxy VOD. L'interface ajoute des cases à cocher dans `SeriesModal`, un bouton dans `VODModal` et une page « Téléchargements ».

**Tech Stack:** Django + DRF, Celery (Redis), requests, React + Mantine, Vitest, Docker.

**Spec:** `docs/superpowers/specs/2026-12-11-telechargement-vod-design.md`

## Global Constraints

- Ne jamais dépasser le nombre de connexions autorisé par le fournisseur.
- Un fichier n'a son nom final que s'il est complet ; sinon il reste en `.part`.
- Un seul téléchargement à la fois (file Celery `downloads`, concurrence 1).
- API et contrôles d'interface réservés aux administrateurs (`IsAdmin`, `user_level >= 10`).
- Racine : `/data/downloads` (variable `DISPATCHARR_DOWNLOADS_DIR`), reliée à `~/Movies/Dispatcharr`.
- Noms : `Films/Titre (année).ext`, `Séries/Titre/Saison 02/Titre - S02E01.ext`.
- Aucune URL fournisseur ni identifiant dans nos journaux, nos messages d'erreur ou l'API.
- Fichiers existants : points d'accroche seulement.
- Branche `feat/offline-downloads`. Aucun `push`.
- Tests serveur : `docker/local-test.sh <labels>`. Tests interface : `cd frontend && npx vitest --run <fichiers>`. Après `npm install`, annuler les changements de `package-lock.json`.
- Référence avant travaux : 333 tests `apps.vod apps.proxy.vod_proxy` et 107 tests des trois fichiers `SeriesModal`, `VODModal`, `Sidebar` passent.

## Review Focus

1. Le fournisseur répond 200 avec une page d'erreur ou un corps vide : échec, jamais « terminé » (tâche 2).
2. Reprise alors que le fournisseur ignore `Range` : on repart de zéro, sans concaténer (tâche 2).
3. Deux contenus différents avec le même titre : deux fichiers, aucun écrasement (tâche 1).
4. Même contenu redemandé : pas de doublon ; si le fichier a été supprimé dans le Finder, on peut le retélécharger (tâche 4).
5. La connexion fournisseur est libérée après échec, annulation ou exception imprévue (tâche 3).

---

### Task 1: Socle (branche, script de test, modèle, noms de fichiers)

**Files:**
- Create: `docker/local-test.sh`, `apps/downloads/{__init__.py,apps.py,models.py,paths.py}`, `apps/downloads/migrations/0001_initial.py`, `apps/downloads/tests/{__init__.py,test_paths.py}`
- Modify: `dispatcharr/settings.py` (`INSTALLED_APPS`, après `apps.timeshift`), `docker/init/03-init-dispatcharr.sh` (ajouter `/data/downloads` aux dossiers créés)

**Interfaces (produit):**
- `VodDownload` : `content_type` (`movie`|`episode`), `content_uuid: UUID`, `m3u_account_id: int|null`, `stream_id: str` (blank), `source_key: str` (blank), `title: str`, `relative_path: str` (blank), `status` (`queued`|`downloading`|`done`|`failed`|`cancelled`, défaut `queued`), `bytes_done: bigint = 0`, `bytes_total: bigint|null`, `error: str` (blank), `attempts: int = 0`, `created_at`, `updated_at`. Tri par `created_at`, `id`.
- `paths.downloads_root() -> Path`
- `paths.build_relative_path(content_obj, content_type: str, extension: str, taken: set[str]) -> str`
- `paths.resolve_inside_root(relative_path: str) -> Path` (`ValueError` si hors racine)

- [ ] **Step 1:** `git switch -c feat/offline-downloads`, puis committer la spec et ce plan (`docs: spec et plan du téléchargement hors ligne`).
- [ ] **Step 2:** Créer `docker/local-test.sh` (exécutable) : réseau et conteneur `postgres:17` jetables (`dispatch`/`secret`/`dispatcharr`), puis l'image `ghcr.io/dispatcharr/dispatcharr:latest` avec le dépôt monté en lecture seule sur `/app`, `POSTGRES_HOST`, `DJANGO_SECRET_KEY=test-only`, `PYTHONDONTWRITEBYTECODE=1` ; dedans `redis-server --daemonize yes`, attendre la base, `/dispatcharrpy/bin/python manage.py test "$@"`. Nettoyage par `trap`, code de sortie conservé.
- [ ] **Step 3:** `docker/local-test.sh apps.vod apps.proxy.vod_proxy` → `Ran 333 tests`, `OK`.
- [ ] **Step 4:** Écrire `test_paths.py` (`SimpleTestCase`, objets factices avec `name`, `year`, `series.name`, `season_number`, `episode_number`) :

```python
assert build_relative_path(movie("Dune", 2021), "movie", "mkv", set()) == "Films/Dune (2021).mkv"
assert build_relative_path(movie("Dune", None), "movie", "mp4", set()) == "Films/Dune.mp4"
assert build_relative_path(episode("Lost", 2, 1), "episode", "mkv", set()) == "Séries/Lost/Saison 02/Lost - S02E01.mkv"
assert build_relative_path(episode("Lost", None, None), "episode", "mkv", set()) == "Séries/Lost/Saison 00/Lost - S00E00.mkv"
assert build_relative_path(movie("Dune", 2021), "movie", "mkv", {"Films/Dune (2021).mkv"}) == "Films/Dune (2021) (2).mkv"
# titres hostiles : aucun séparateur ni ".." ne survit
p = build_relative_path(movie("../../etc/x: y?", None), "movie", "../sh", set())
assert p.startswith("Films/") and p.count("/") == 1 and p.endswith(".mp4")
assert len(build_relative_path(movie("é" * 400, None), "movie", "mkv", set()).split("/")[-1].encode()) <= 255
with self.assertRaises(ValueError): resolve_inside_root("../hors.mkv")
```

- [ ] **Step 5:** `docker/local-test.sh apps.downloads` → échec à l'import.
- [ ] **Step 6:** Écrire l'application, le modèle, la migration (`makemigrations downloads` dans le même conteneur, dépôt monté en écriture) et `paths.py`. Extension non conforme à `[A-Za-z0-9]{1,5}` → `mp4`. Garder assez de marge sous 255 octets pour ` (99)` et `.part`.
- [ ] **Step 7:** Tests → `OK`. Commit `feat(downloads): modèle et noms de fichiers`.

### Task 2: Moteur de transfert

**Files:** Create `apps/downloads/engine.py`, `apps/downloads/tests/test_engine.py`

**Interfaces (produit):**
- `class DownloadError(Exception)` : `message: str` (français, sans URL), `retryable: bool`
- `class DownloadCancelled(Exception)`
- `fetch(url: str, headers: dict, part_path: Path, on_progress: Callable[[int, int|None], bool], session=requests) -> int` : écrit dans `part_path`, renvoie la taille finale. `on_progress` renvoyant `False` lève `DownloadCancelled`. Ne renomme rien.

Règles : si `part_path` a N > 0 octets, envoyer `Range: bytes=N-`. Réponse 206 commençant à N : ajouter. Réponse 200 : réécrire depuis zéro. 416 ou 206 commençant ailleurs : supprimer le `.part`, `DownloadError(retryable=True)`. `timeout=(10, 60)`, `stream=True`, blocs de 1 Mio. Avant d'écrire, exiger `shutil.disk_usage(...).free >= reste + 1 Gio`.

- [ ] **Step 1:** Tests avec une session factice (`status_code`, `headers`, `iter_content`) :
  - `test_complete_download` : 200, `Content-Length: 6`, corps `abcdef` → renvoie 6, contenu `abcdef`.
  - `test_resume_appends_on_206` : `.part` = `abc`, 206 `Content-Range: bytes 3-5/6` → `abcdef`, en-tête `Range == "bytes=3-"`.
  - `test_server_ignoring_range_restarts` : `.part` = `abc`, 200 corps `abcdef` → `abcdef` (pas `abcabcdef`).
  - `test_short_body_is_retryable` : `Content-Length: 6`, corps `abc` → `DownloadError`, `retryable is True`, `.part` conservé.
  - `test_html_page_rejected` : 200 `Content-Type: text/html` → `DownloadError`, `retryable is False`.
  - `test_empty_body_rejected`, `test_http_404_not_retryable`, `test_http_503_retryable`.
  - `test_unknown_size_rejected` : ni `Content-Length` ni `Transfer-Encoding: chunked` → `DownloadError`.
  - `test_cancel` : `on_progress` → `False` → `DownloadCancelled`.
  - `test_disk_full` : `disk_usage` simulé → `DownloadError` « Espace disque insuffisant », non réessayable.
  - `test_error_message_has_no_url` : `requests.ConnectionError("http://h/series/user/pass/1.mkv")` → `"pass" not in e.message`.
- [ ] **Step 2:** `docker/local-test.sh apps.downloads` → échec.
- [ ] **Step 3:** Écrire `engine.py`.
- [ ] **Step 4:** Tests → `OK`. Commit `feat(downloads): moteur de transfert avec reprise`.

### Task 3: Tâche de fond et worker dédié

**Files:**
- Create: `apps/downloads/tasks.py`, `apps/downloads/tests/test_tasks.py`
- Modify: `apps/downloads/apps.py`, `dispatcharr/celery.py` (`task_routes`), `docker/uwsgi.ini` (après le worker `dvr`)

**Interfaces:**
- Consomme : `VodDownload`, `paths.*`, `engine.fetch`; `_select_vod_stream(content_type, content_uuid, preferred_m3u_account_id, preferred_stream_id)` de `apps.proxy.vod_proxy.views` ; `reserve_profile_slot(profile, redis)` / `release_profile_slot(profile.id, redis)` de `apps.m3u.connection_pool` ; `m3u_account.get_user_agent_string()`.
- Produit : tâche `apps.downloads.tasks.run_download(download_id: int)`, `enqueue(download_id: int, countdown: int = 0)`, `requeue_unfinished() -> int`.

Déroulé de `run_download` :
1. Prise atomique `filter(id=..., status="queued").update(status="downloading")` ; 0 ligne → sortir.
2. Sélection de source. Rien ou réservation refusée → s'il existe une source active, `queued`, erreur « En attente d'une connexion libre », `enqueue(countdown=30)` ; sinon `failed` « Contenu introuvable chez le fournisseur ».
3. `source_key = f"{account.id}:{relation_stream_id}"` ; s'il diffère de l'ancien, supprimer le `.part`. Le `stream_id` et le `container_extension` viennent de la relation correspondant à l'URL choisie.
4. `relative_path` attribué une seule fois (`taken` = chemins des autres lignes + fichiers présents).
5. `fetch` ; progression enregistrée au plus une fois par seconde, et `on_progress` renvoie `False` si la ligne est `cancelled` ou absente.
6. Succès : `.part` → nom final, `done`. Annulation : supprimer le `.part`. `DownloadError` réessayable et `attempts < 3` : `queued`, `enqueue(countdown=60)` ; sinon `failed`. Autre exception : `failed` « Erreur inattendue », journaliser seulement le nom de la classe.
7. `finally` : libérer la connexion réservée.

`requeue_unfinished` : `downloading` → `queued`, puis `enqueue` de toutes les lignes `queued`. Appelé par un récepteur `worker_ready` dans `apps.py`, seulement si `sender.hostname` commence par `downloads@` (Redis est vidé au démarrage, les messages en file sont perdus).

Route : `'apps.downloads.tasks.run_download': {'queue': 'downloads'}`. Worker :
`attach-daemon = nice -n $(CELERY_NICE_LEVEL) celery --quiet -A dispatcharr worker -Q downloads -n downloads@%%h --pool=threads --concurrency=1`

- [ ] **Step 1:** Tests (`TestCase` ; sélection, réservation, `fetch` et `enqueue` simulés ; racine dans un dossier temporaire) :
  - `test_success_renames_part_and_marks_done`
  - `test_no_free_slot_requeues` : statut `queued`, `enqueue` appelé avec `countdown=30`, `fetch` non appelé, rien à libérer.
  - `test_slot_released_on` (sous-tests `DownloadError`, `DownloadCancelled`, `RuntimeError`) : `release_profile_slot.assert_called_once_with(profile.id, redis)`.
  - `test_cancel_removes_part`
  - `test_retry_limit` : 3ᵉ échec réessayable → `failed`.
  - `test_source_change_discards_part`
  - `test_already_claimed_is_ignored`
  - `test_requeue_unfinished` : `downloading` + `queued` → 2 ; `done` ignoré.
- [ ] **Step 2:** `docker/local-test.sh apps.downloads` → échec.
- [ ] **Step 3:** Écrire la tâche et les points d'accroche.
- [ ] **Step 4:** Tests → `OK`. Commit `feat(downloads): tâche Celery et worker dédié`.

### Task 4: API

**Files:**
- Create: `apps/downloads/{serializers.py,api_views.py,api_urls.py}`, `apps/downloads/tests/test_api.py`
- Modify: `apps/api/urls.py` (`path('downloads/', include(('apps.downloads.api_urls', 'downloads'), namespace='downloads'))`)

**Interfaces (produit),** toutes en `IsAdmin` :
- `GET /api/downloads/` → liste non paginée : `id, content_type, content_uuid, title, status, bytes_done, bytes_total, relative_path, error, file_exists, created_at`
- `POST /api/downloads/` `{content_type, content_uuids: [..], m3u_account_id?, stream_id?}` → 201 `{created: n, skipped: n}`
- `POST /api/downloads/{id}/cancel/` (depuis `queued`/`downloading`), `POST /api/downloads/{id}/retry/` (depuis `failed`/`cancelled`), sinon 409
- `DELETE /api/downloads/{id}/` → supprime fichier, `.part` et ligne

Titre : film `Titre (année)`, épisode `Série - S02E01 - Nom`. Un contenu déjà `queued`, `downloading`, ou `done` avec fichier présent est ignoré (`skipped`). Une ligne `done` sans fichier, `failed` ou `cancelled` est réutilisée. `retry` remet `attempts` à 0.

- [ ] **Step 1:** Tests : `test_non_admin_forbidden` (403 sur les cinq routes) ; `test_create_enqueues_each` ; `test_create_skips_duplicates` (même requête deux fois → `{created: 0, skipped: 2}`) ; `test_create_reuses_done_row_when_file_deleted` ; `test_create_unknown_uuid_is_400` et rien n'est créé ; `test_cancel_and_retry_transitions` ; `test_delete_removes_files` ; `test_response_never_contains_provider_url`.
- [ ] **Step 2:** `docker/local-test.sh apps.downloads` → échec.
- [ ] **Step 3:** Écrire sérialiseur, vues, routes.
- [ ] **Step 4:** `docker/local-test.sh apps.downloads tests.test_openapi_schema` → `OK`. Commit `feat(downloads): API`.

### Task 5: Sélection et boutons dans les fiches

**Files:**
- Modify: `frontend/src/api.js`, `frontend/src/components/SeriesModal.jsx`, `frontend/src/components/VODModal.jsx`, leurs tests (les mocks `lucide-react` et `@mantine/core` doivent déclarer `Download` et `Checkbox`)

**Interfaces (produit),** dans `API`, sur le modèle des méthodes voisines (`errorNotification`) : `getDownloads()`, `createDownloads({content_type, content_uuids, m3u_account_id, stream_id})`, `cancelDownload(id)`, `retryDownload(id)`, `deleteDownload(id)`.

Comportement : comme dans la spec. Cases à cocher, « Tout sélectionner (série) » (devient « Tout désélectionner » quand tout est coché), « Télécharger (N) » désactivé à 0, bouton ⬇ par épisode, marque « Téléchargé » ou « En file ». Le clic sur une case ne déplie pas la ligne. La sélection se vide à la fermeture, au changement de source et après envoi. La source envoyée suit la même règle que `getEpisodeStreamUrl` (`stream_id` sinon `m3u_account_id`). Notification « N ajouté(s), M déjà présent(s) ». Rien de tout cela pour un non-administrateur. Le `colSpan` de la ligne dépliée suit le nombre de colonnes.

- [ ] **Step 1:** Tests `SeriesModal` : `sélectionne la saison affichée par la case d'en-tête` ; `conserve la sélection en changeant de saison` ; `Tout sélectionner (série) envoie tous les uuid` ; `transmet la source choisie` ; `n'affiche rien au non-administrateur`. Test `VODModal` : `Télécharger appelle createDownloads` avec `content_type: 'movie'`.
- [ ] **Step 2:** `npx vitest --run src/components/__tests__/SeriesModal.test.jsx src/components/__tests__/VODModal.test.jsx` → les nouveaux échouent.
- [ ] **Step 3:** Implémenter.
- [ ] **Step 4:** Même commande → tout passe. Commit `feat(downloads): sélection des épisodes et boutons`.

### Task 6: Page « Téléchargements »

**Files:**
- Create: `frontend/src/pages/Downloads.jsx`, `frontend/src/pages/__tests__/Downloads.test.jsx`
- Modify: `frontend/src/App.jsx` (route `/downloads`), `frontend/src/config/navigation.js` (entrée `downloads`, libellé « Téléchargements », icône `Download`, `adminOnly`, après `vods` dans `DEFAULT_ADMIN_ORDER`)

**Interfaces:** consomme les méthodes `API` de la tâche 5.

La page relit `getDownloads()` toutes les 3 s et arrête à la fermeture. Colonnes : titre, état (pourcentage si en cours, raison si échec, « Fichier supprimé » si terminé sans fichier), taille, actions selon l'état. Supprimer un fichier demande confirmation dans la page (composant de confirmation existant du projet, pas `window.confirm`). En tête : « Fichiers dans ~/Movies/Dispatcharr — à ouvrir avec VLC ».

- [ ] **Step 1:** Tests : état vide ; `45 %` pour 45/100 octets ; raison d'échec et bouton « Réessayer » ; « Annuler » appelle `cancelDownload(id)` ; plus de relecture après démontage (faux minuteurs).
- [ ] **Step 2:** `npx vitest --run src/pages/__tests__/Downloads.test.jsx` → échec.
- [ ] **Step 3:** Implémenter page, route, navigation.
- [ ] **Step 4:** `npm run test` et `npm run build` → tout passe (adapter les tests `Sidebar` si l'ordre du menu y est fixé). Commit `feat(downloads): page de suivi`.

### Task 7: Image locale, installation et essai réel

**Files:** Create `docker/docker-compose.local.yml` ; Modify `CHANGELOG.md` (section `Unreleased`)

Surcharge de `docker-compose.aio.yml` : `image: dispatcharr-local:latest` et volume `${HOME}/Movies/Dispatcharr:/data/downloads`.

- [ ] **Step 1:** `docker/local-test.sh apps tests core` et `cd frontend && npm run test` → noter tout échec et vérifier s'il existe aussi sur `main`.
- [ ] **Step 2:** `docker build -f docker/Dockerfile -t dispatcharr-local:latest .`
- [ ] **Step 3:** Arrêter le conteneur, sauvegarder le volume `docker_dispatcharr_data` dans `~/Documents/dispatcharr-data-avant-telechargement.tar.gz`, créer `~/Movies/Dispatcharr`.
- [ ] **Step 4:** `docker compose -f docker/docker-compose.aio.yml -f docker/docker-compose.local.yml up -d` ; vérifier HTTP 200 sur `localhost:9191`, la migration `downloads` et le worker `downloads@` dans les journaux.
- [ ] **Step 5:** Essai réel (il faut une source Xtream Codes, à ajouter par l'utilisateur) : télécharger deux épisodes et un film ; redémarrer le conteneur pendant un transfert et vérifier la reprise ; vérifier que le mot de passe de la source n'apparaît pas dans les journaux des tâches de téléchargement ; l'utilisateur coupe internet et lit les fichiers dans VLC. Sans source, le dire clairement : l'essai reste à faire.
- [ ] **Step 6:** Commit `feat(downloads): image locale et changelog`.
