"""모든 주소는 /ops/ 아래 (STACK-SPEC §5)."""
from django.contrib import admin
from django.urls import path

from appdata import views as appviews
from search import views as searchviews

urlpatterns = [
    path("ops/healthz", appviews.healthz, name="healthz"),
    path("ops/admin/stats/", admin.site.admin_view(appviews.stats_page), name="ops-stats"),
    path("ops/admin/", admin.site.urls),
    path("ops/api/search", searchviews.SearchView.as_view(), name="api-search"),
    path("ops/api/suggest", searchviews.SuggestView.as_view(), name="api-suggest"),
    path("ops/api/index/sync", searchviews.SyncView.as_view(), name="api-sync"),
    path("ops/api/stats/overview", searchviews.StatsView.as_view(), name="api-stats"),
]
