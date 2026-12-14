from rest_framework.routers import SimpleRouter

from apps.downloads.api_views import VodDownloadViewSet

app_name = "downloads"

router = SimpleRouter()
router.register(r"", VodDownloadViewSet, basename="download")

urlpatterns = router.urls
