(* Processes, signals, threads and sockets, through the unix, threads and str
   libraries. *)

let read channel = In_channel.input_all channel

let () =
  assert (Sys.command "exit 3" = 3);
  let output = Unix.open_process_in "echo from a shell" in
  assert (read output = "from a shell\n");
  assert (Unix.close_process_in output = WEXITED 0);
  let sorted, input = Unix.open_process_args "/usr/bin/sort" [| "sort"; "-r" |] in
  output_string input "a\nb\n";
  close_out input;
  assert (read sorted = "b\na\n");
  assert (Unix.close_process (sorted, input) = WEXITED 0);
  match Unix.create_process "/missing" [| "missing" |] Unix.stdin Unix.stdout Unix.stderr with
  | _ -> assert false
  | exception Unix.Unix_error (ENOENT, "create_process", "/missing") -> ()

let () =
  match Unix.fork () with
  | _ -> assert false
  | exception Unix.Unix_error (ENOSYS, "fork", "") -> ()

let () =
  let caught = ref [] in
  let note name = Sys.Signal_handle (fun _ -> caught := name :: !caught) in
  Sys.set_signal Sys.sigusr1 (note "usr1");
  Sys.set_signal Sys.sigalrm (note "alrm");
  Unix.kill (Unix.getpid ()) Sys.sigusr1;
  ignore (Unix.setitimer ITIMER_REAL { it_interval = 0.; it_value = 0.01 });
  while List.length !caught < 2 do
    Unix.sleepf 0.01
  done;
  assert (!caught = [ "alrm"; "usr1" ])

(* The threads take turns even when neither blocks. *)
let () =
  let turn = Atomic.make 0 in
  let player me =
    for round = 0 to 4 do
      while Atomic.get turn <> (round * 2) + me do
        ()
      done;
      Atomic.incr turn
    done
  in
  List.iter Thread.join (List.init 2 (Thread.create player));
  assert (Atomic.get turn = 10)

let () =
  let server = Unix.socket PF_INET SOCK_STREAM 0 in
  Unix.bind server (ADDR_INET (Unix.inet_addr_loopback, 0));
  Unix.listen server 1;
  let echo () =
    let client, _ = Unix.accept server in
    let from = Unix.in_channel_of_descr client in
    let line = input_line from in
    let reply = Unix.out_channel_of_descr client in
    output_string reply (String.uppercase_ascii line);
    close_out reply
  in
  let thread = Thread.create echo () in
  let from, reply = Unix.open_connection (Unix.getsockname server) in
  output_string reply "hello\n";
  flush reply;
  assert (read from = "HELLO");
  Thread.join thread

let () =
  assert (Str.split (Str.regexp "[ ,]+") "a, b  c" = [ "a"; "b"; "c" ]);
  print_endline "ok"
