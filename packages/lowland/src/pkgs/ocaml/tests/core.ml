(* The language, garbage collector, effects and domains, without C parts. *)

(* Allocates enough to grow, collect and compact the heap. *)
let () =
  let module M = Map.Make (Int) in
  let map = ref M.empty in
  for i = 1 to 100_000 do
    map := M.add (i * 7919 mod 100_003) (string_of_int i) !map
  done;
  Gc.compact ();
  assert (M.cardinal !map = 100_000);
  assert (M.find 7919 !map = "1");
  map := M.empty;
  let before = (Gc.stat ()).live_words in
  Gc.compact ();
  assert ((Gc.stat ()).live_words <= before)

(* A larger minor heap moves the reserved area. *)
let () =
  Gc.set { (Gc.get ()) with minor_heap_size = 1_048_576 };
  let lists = List.init 1000 (fun i -> List.init 100 (fun j -> i * j)) in
  Gc.full_major ();
  assert (List.fold_left (fun n l -> n + List.length l) 0 lists = 100_000)

(* 31-bit integers, boxed ones, and floats. *)
let () =
  assert (Sys.word_size = 32 && Sys.int_size = 31);
  assert (max_int + 1 = min_int);
  assert (Int64.(mul 3_000_000_000L 3L) = 9_000_000_000L);
  assert (Printf.sprintf "%.17g %h" 0.1 1.5 = "0.10000000000000001 0x1.8p+0");
  assert (Int32.of_float 3.99 = 3l)

let () =
  let rec depth n = if n = 0 then 0 else 1 + depth (n - 1) in
  assert (depth 1_000_000 = 1_000_000);
  let rec forever n = 1 + forever (n + 1) in
  match forever 0 with
  | _ -> assert false
  | exception Stack_overflow -> ()

let () =
  let value = [ Some "a", [| 1.5; nan |]; None, [||] ] in
  let copy = Marshal.(from_string (to_string value []) 0) in
  assert (compare value copy = 0);
  let twice : int -> int = Marshal.(from_string (to_string (fun x -> x * 2) [ Closures ]) 0) in
  assert (twice 21 = 42)

type _ Effect.t += Ask : int -> int Effect.t

let () =
  let open Effect.Deep in
  let answer =
    match Effect.perform (Ask 20) + Effect.perform (Ask 1) with
    | n -> n
    | effect Ask n, k -> continue k (n * 2)
  in
  assert (answer = 42)

(* Domains collect together, so each has to stop for the others. *)
let () =
  let total = Atomic.make 0 in
  let work id () =
    for i = 1 to 20_000 do
      let text = String.concat "," (List.init 5 (fun j -> string_of_int (i + j + id))) in
      ignore (Atomic.fetch_and_add total (if String.length text > 0 then 1 else 0))
    done;
    Gc.full_major ();
    id
  in
  let ids = List.map Domain.join (List.init 4 (fun id -> Domain.spawn (work id))) in
  assert (ids = [ 0; 1; 2; 3 ]);
  assert (Atomic.get total = 80_000)

let () = print_endline "ok"
