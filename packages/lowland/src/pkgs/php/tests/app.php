<?php
// A small app on the Flight framework: notes, kept in SQLite.
require __DIR__ . "/vendor/autoload.php";

Flight::register("db", PDO::class, ["sqlite:/tmp/notes.db"], function (PDO $db) {
    $db->exec("create table if not exists notes (id integer primary key, text text not null)");
});
Flight::route("GET /notes", fn() => Flight::json(Flight::db()->query("select * from notes")->fetchAll(PDO::FETCH_ASSOC)));
Flight::route("POST /notes", function () {
    Flight::db()->prepare("insert into notes (text) values (?)")->execute([Flight::request()->data->text]);
    Flight::json(["id" => (int) Flight::db()->lastInsertId()], 201);
});
Flight::route("GET /notes/@id:[0-9]+", function (string $id) {
    $query = Flight::db()->prepare("select text from notes where id = ?");
    $query->execute([$id]);
    $text = $query->fetchColumn();
    if ($text === false) Flight::halt(404, "no such note");
    echo "<p>", htmlspecialchars($text), "</p>";
});
Flight::start();
