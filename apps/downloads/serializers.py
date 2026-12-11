from rest_framework import serializers

from apps.downloads.models import VodDownload
from apps.downloads.paths import resolve_inside_root
from apps.vod.models import Episode, Movie
from apps.vod.serializers import vodlogo_cache_url


def _details(content, request):
    logo = content.logo
    return {
        "uuid": str(content.uuid),
        "name": content.name,
        "year": content.year,
        "rating": content.rating,
        "genre": content.genre,
        "description": content.description,
        "logo": logo
        and {"url": logo.url, "cache_url": vodlogo_cache_url(request, logo)},
        "season": None,
        "episode": None,
        "episode_name": None,
    }


def catalog_details(rows, request) -> dict:
    """Posters and titles of the downloaded content, in two queries."""
    wanted = {"movie": [], "episode": []}
    for row in rows:
        wanted[row.content_type].append(row.content_uuid)
    found = {
        ("movie", movie.uuid): _details(movie, request)
        for movie in Movie.objects.filter(uuid__in=wanted["movie"]).select_related(
            "logo"
        )
    }
    for episode in Episode.objects.filter(uuid__in=wanted["episode"]).select_related(
        "series__logo"
    ):
        found["episode", episode.uuid] = {
            **_details(episode.series, request),
            "season": episode.season_number,
            "episode": episode.episode_number,
            "episode_name": episode.name,
        }
    return found


class VodDownloadSerializer(serializers.ModelSerializer):
    file_exists = serializers.SerializerMethodField()
    media = serializers.SerializerMethodField()

    class Meta:
        model = VodDownload
        fields = [
            "id",
            "content_type",
            "content_uuid",
            "title",
            "status",
            "bytes_done",
            "bytes_total",
            "relative_path",
            "error",
            "file_exists",
            "created_at",
            "media",
        ]

    def get_media(self, row):
        return self.context.get("media", {}).get((row.content_type, row.content_uuid))

    def get_file_exists(self, row) -> bool:
        if row.status != "done" or not row.relative_path:
            return False
        try:
            return resolve_inside_root(row.relative_path).is_file()
        except (OSError, ValueError):
            return False


class CreateDownloadsSerializer(serializers.Serializer):
    content_type = serializers.ChoiceField(choices=["movie", "episode"])
    content_uuids = serializers.ListField(
        child=serializers.UUIDField(), allow_empty=False, max_length=2000
    )
    m3u_account_id = serializers.IntegerField(required=False, allow_null=True)
    stream_id = serializers.CharField(
        required=False, allow_blank=True, allow_null=True, max_length=255
    )
