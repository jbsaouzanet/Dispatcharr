from rest_framework import serializers

from apps.downloads.models import VodDownload
from apps.downloads.paths import resolve_inside_root


class VodDownloadSerializer(serializers.ModelSerializer):
    file_exists = serializers.SerializerMethodField()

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
        ]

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
