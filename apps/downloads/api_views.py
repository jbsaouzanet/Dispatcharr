from django.db import transaction
from rest_framework import mixins, status, viewsets
from rest_framework.decorators import action
from rest_framework.response import Response

from apps.accounts.permissions import IsAdmin
from apps.downloads.models import VodDownload
from apps.downloads.paths import resolve_inside_root
from apps.downloads.serializers import (
    CreateDownloadsSerializer,
    VodDownloadSerializer,
    catalog_details,
)
from apps.downloads.tasks import enqueue
from apps.vod.models import Episode, M3UEpisodeRelation, M3UMovieRelation, Movie


def _title(content, content_type):
    if content_type == "movie":
        year = f" ({content.year})" if content.year else ""
        name = content.name
        if year and name.endswith(year.strip()):
            year = ""
        return f"{name}{year}"[:600]
    season = content.season_number or 0
    number = content.episode_number or 0
    return f"{content.series.name} - S{season:02d}E{number:02d} - {content.name}"[:600]


def _relink_refreshed_content():
    """A catalogue refresh can recreate content under a new UUID.

    The provider's own account and stream id still identify it.
    """
    for content_type, model, relations, field in (
        ("movie", Movie, M3UMovieRelation, "movie"),
        ("episode", Episode, M3UEpisodeRelation, "episode"),
    ):
        rows = VodDownload.objects.filter(content_type=content_type).exclude(
            source_key=""
        )
        orphans = rows.exclude(content_uuid__in=model.objects.values("uuid"))
        for row in orphans:
            account_id, _, stream_id = row.source_key.partition(":")
            relation = (
                relations.objects.filter(
                    m3u_account_id=account_id, stream_id=stream_id
                )
                .select_related(field)
                .first()
            )
            if relation is None:
                continue
            new_uuid = getattr(relation, field).uuid
            if not VodDownload.objects.filter(
                content_type=content_type, content_uuid=new_uuid
            ).exists():
                VodDownload.objects.filter(id=row.id).update(content_uuid=new_uuid)


def _remove_files(row, include_final):
    if not row.relative_path:
        return
    try:
        target = resolve_inside_root(row.relative_path)
    except ValueError:
        return
    target.with_name(target.name + ".part").unlink(missing_ok=True)
    if include_final:
        target.unlink(missing_ok=True)


class VodDownloadViewSet(
    mixins.ListModelMixin, mixins.DestroyModelMixin, viewsets.GenericViewSet
):
    queryset = VodDownload.objects.all()
    serializer_class = VodDownloadSerializer
    permission_classes = [IsAdmin]
    pagination_class = None

    def list(self, request, *args, **kwargs):
        _relink_refreshed_content()
        rows = list(self.get_queryset())
        context = self.get_serializer_context()
        context["media"] = catalog_details(rows, request)
        return Response(VodDownloadSerializer(rows, many=True, context=context).data)

    def create(self, request):
        payload = CreateDownloadsSerializer(data=request.data)
        payload.is_valid(raise_exception=True)
        data = payload.validated_data
        content_type = data["content_type"]
        wanted = list(dict.fromkeys(data["content_uuids"]))

        queryset = (
            Movie.objects.all()
            if content_type == "movie"
            else Episode.objects.select_related("series")
        )
        contents = {c.uuid: c for c in queryset.filter(uuid__in=wanted)}
        if len(contents) != len(wanted):
            return Response(
                {"error": "Contenu introuvable"}, status=status.HTTP_400_BAD_REQUEST
            )

        _relink_refreshed_content()
        to_enqueue = []
        skipped = 0
        with transaction.atomic():
            for content_uuid in wanted:
                title = _title(contents[content_uuid], content_type)
                # Locked, and unique per content: a double click adds nothing.
                row, created = VodDownload.objects.select_for_update().get_or_create(
                    content_type=content_type,
                    content_uuid=content_uuid,
                    defaults={"title": title},
                )
                if not created and (
                    row.status in ("queued", "downloading")
                    or (
                        row.status == "done"
                        and VodDownloadSerializer().get_file_exists(row)
                    )
                ):
                    skipped += 1
                    continue
                row.title = title
                row.m3u_account_id = data.get("m3u_account_id")
                row.stream_id = data.get("stream_id") or ""
                row.status = "queued"
                row.bytes_done = 0
                row.bytes_total = None
                row.error = ""
                row.attempts = 0
                row.save()
                to_enqueue.append(row.id)
        # After the commit, so the worker can see the rows.
        for download_id in to_enqueue:
            enqueue(download_id)
        return Response(
            {"created": len(to_enqueue), "skipped": skipped},
            status=status.HTTP_201_CREATED,
        )

    def perform_destroy(self, row):
        _remove_files(row, include_final=True)
        row.delete()

    @action(detail=True, methods=["post"])
    def cancel(self, request, pk=None):
        row = self.get_object()
        changed = VodDownload.objects.filter(
            id=row.id, status__in=["queued", "downloading"]
        ).update(status="cancelled", error="")
        if not changed:
            return Response(status=status.HTTP_409_CONFLICT)
        _remove_files(row, include_final=False)
        return Response({"status": "cancelled"})

    @action(detail=True, methods=["post"])
    def retry(self, request, pk=None):
        row = self.get_object()
        changed = VodDownload.objects.filter(
            id=row.id, status__in=["failed", "cancelled"]
        ).update(status="queued", attempts=0, error="")
        if not changed:
            return Response(status=status.HTTP_409_CONFLICT)
        enqueue(row.id)
        return Response({"status": "queued"})
