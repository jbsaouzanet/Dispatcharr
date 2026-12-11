from celery.signals import worker_ready
from django.apps import AppConfig


def _resume_downloads(sender=None, **_kwargs):
    # Only the dedicated worker resumes, so each item is queued once.
    if str(getattr(sender, "hostname", "")).startswith("downloads@"):
        from apps.downloads.tasks import requeue_unfinished

        requeue_unfinished()


class DownloadsConfig(AppConfig):
    default_auto_field = "django.db.models.BigAutoField"
    name = "apps.downloads"
    label = "downloads"

    def ready(self):
        worker_ready.connect(
            _resume_downloads, weak=False, dispatch_uid="downloads_resume"
        )
