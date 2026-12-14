from django.db import models


class VodDownload(models.Model):
    """A movie or episode saved to disk for offline viewing."""

    class Status(models.TextChoices):
        QUEUED = "queued"
        DOWNLOADING = "downloading"
        DONE = "done"
        FAILED = "failed"
        CANCELLED = "cancelled"

    # Content is referenced by value: a VOD refresh may delete or recreate rows.
    content_type = models.CharField(
        max_length=10, choices=[("movie", "movie"), ("episode", "episode")]
    )
    content_uuid = models.UUIDField(db_index=True)
    m3u_account_id = models.IntegerField(null=True, blank=True)
    stream_id = models.CharField(max_length=255, blank=True, default="")
    # "account:stream" that produced the current .part file
    source_key = models.CharField(max_length=300, blank=True, default="")
    title = models.CharField(max_length=600)
    relative_path = models.CharField(max_length=800, blank=True, default="")
    status = models.CharField(
        max_length=12, choices=Status.choices, default=Status.QUEUED, db_index=True
    )
    bytes_done = models.BigIntegerField(default=0)
    bytes_total = models.BigIntegerField(null=True, blank=True)
    error = models.CharField(max_length=255, blank=True, default="")
    attempts = models.IntegerField(default=0)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ["created_at", "id"]
        constraints = [
            models.UniqueConstraint(
                fields=["content_type", "content_uuid"],
                name="downloads_one_row_per_content",
            )
        ]

    def __str__(self):
        return f"{self.title} ({self.status})"
