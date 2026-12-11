from types import SimpleNamespace

from django.test import SimpleTestCase

from apps.downloads.paths import build_relative_path, resolve_inside_root


def movie(name, year):
    return SimpleNamespace(name=name, year=year)


def episode(series, season, number):
    return SimpleNamespace(
        name="x",
        series=SimpleNamespace(name=series),
        season_number=season,
        episode_number=number,
    )


class BuildRelativePathTests(SimpleTestCase):
    def test_movie_with_and_without_year(self):
        self.assertEqual(
            build_relative_path(movie("Dune", 2021), "movie", "mkv", set()),
            "Films/Dune (2021).mkv",
        )
        self.assertEqual(
            build_relative_path(movie("Dune", None), "movie", "mp4", set()),
            "Films/Dune.mp4",
        )

    def test_episode(self):
        self.assertEqual(
            build_relative_path(episode("Lost", 2, 1), "episode", "mkv", set()),
            "Séries/Lost/Saison 02/Lost - S02E01.mkv",
        )
        untitled = episode("Lost", None, None)
        untitled.name = ""
        self.assertEqual(
            build_relative_path(untitled, "episode", "mkv", set()),
            "Séries/Lost/Saison 00/Lost - S00E00.mkv",
        )

    def test_episode_without_number_is_named_after_its_title(self):
        content = episode("Lost", None, None)
        content.name = "Pilot"
        self.assertEqual(
            build_relative_path(content, "episode", "mkv", set()),
            "Séries/Lost/Saison 00/Lost - Pilot.mkv",
        )

    def test_same_title_does_not_overwrite(self):
        self.assertEqual(
            build_relative_path(
                movie("Dune", 2021), "movie", "mkv", {"Films/Dune (2021).mkv"}
            ),
            "Films/Dune (2021) (2).mkv",
        )

    def test_hostile_title_and_extension(self):
        path = build_relative_path(
            movie("../../etc/x: y?", None), "movie", "../sh", set()
        )
        self.assertTrue(path.startswith("Films/"), path)
        self.assertEqual(path.count("/"), 1, path)
        self.assertTrue(path.endswith(".mp4"), path)
        self.assertNotIn("..", path)

    def test_dot_dot_series_name_stays_inside(self):
        path = build_relative_path(episode("..", 1, 1), "episode", "mkv", set())
        self.assertNotIn("..", path.split("/"))

    def test_long_title_fits_filesystem_limit(self):
        path = build_relative_path(movie("é" * 400, None), "movie", "mkv", set())
        self.assertLessEqual(len((path.split("/")[-1] + ".part").encode()), 255)

    def test_resolve_refuses_to_leave_root(self):
        with self.assertRaises(ValueError):
            resolve_inside_root("../hors.mkv")

    def test_year_already_in_title_is_not_repeated(self):
        self.assertEqual(
            build_relative_path(movie("Dune (2021)", 2021), "movie", "mkv", set()),
            "Films/Dune (2021).mkv",
        )

    def test_collision_ignores_case_like_macos(self):
        self.assertEqual(
            build_relative_path(movie("dune", None), "movie", "mkv", {"Films/Dune.mkv"}),
            "Films/dune (2).mkv",
        )
