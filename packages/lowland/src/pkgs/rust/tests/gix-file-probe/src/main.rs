use std::path::{Path, PathBuf};

fn main() {
    let git_dir = PathBuf::from(
        std::env::args_os()
            .nth(1)
            .expect("usage: gix-file-probe GIT_DIR"),
    );

    let store = gix_ref::file::Store::at(
        git_dir.clone(),
        gix_ref::store::init::Options::default(),
    );
    let packed = store
        .open_packed_buffer()
        .expect("open packed-refs")
        .expect("packed-refs fixture exists");
    assert!(
        packed.iter().expect("iterate packed-refs").count() > 0,
        "packed-refs fixture is empty"
    );

    let graph = gix_commitgraph::at(git_dir.join("objects/info"))
        .expect("open commit-graph fixture");
    assert!(graph.num_commits() > 0, "commit-graph fixture is empty");

    gix_0_90(&git_dir);
    gix_0_91(&git_dir);
    println!("packed-refs, commit-graph, index and object file reads passed");
}

// Follows the tag `packed` through each kind of file.
macro_rules! probe {
    ($name:ident, $commitgraph:ident, $index:ident, $odb:ident, $pack:ident, $refs:ident) => {
        fn $name(git_dir: &Path) {
            use $index::hash::Kind::Sha1;
            use $pack::Find;

            let packed = $refs::file::Store::at(git_dir.to_owned(), Sha1)
                .open_packed_buffer()
                .expect("open packed-refs")
                .expect("packed-refs fixture exists");
            let commit = packed.find("refs/tags/packed").expect("find the tag").target();

            let graph = $commitgraph::at(git_dir.join("objects/info"), Sha1, None)
                .expect("open commit-graph");
            assert!(graph.lookup(commit).is_some(), "the commit is not in the graph");

            let index = $index::File::at(git_dir.join("index"), Sha1, false, Default::default())
                .expect("open index");
            let blob = index.entries()[0].id;

            let odb = $odb::at(git_dir.join("objects"), Sha1).expect("open objects");
            let mut buffer = Vec::new();
            for id in [commit, blob] {
                let (_, location) = odb
                    .try_find(&id, &mut buffer)
                    .expect("read an object")
                    .expect("the object exists");
                assert!(location.is_some(), "the object is not in a pack");
            }
            let loose = $odb::loose::Store::at(git_dir.join("objects"), Sha1);
            let id = loose.iter().next().expect("a loose object exists").expect("list objects");
            loose
                .try_find(&id, &mut buffer)
                .expect("read a loose object")
                .expect("the loose object exists");
        }
    };
}
probe!(gix_0_90, commitgraph_0_42, index_0_58, odb_0_87, pack_0_77, ref_0_69);
probe!(gix_0_91, commitgraph_0_43, index_0_59, odb_0_88, pack_0_78, ref_0_70);
