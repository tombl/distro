; ModuleID = 'copy-exec.c'
source_filename = "copy-exec.c"
target datalayout = "e-m:e-p:32:32-p10:8:8-p20:8:8-i64:64-i128:128-n32:64-S128-ni:1:10:20"
target triple = "wasm32-unknown-linux-musl"

@test_main_pid = internal unnamed_addr global i32 0, align 4
@stack = internal unnamed_addr global ptr null, align 4
@.str = private unnamed_addr constant [7 x i8] c"malloc\00", align 1
@.str.1 = private unnamed_addr constant [37 x i8] c"the new image's memory reads as zero\00", align 1
@.str.2 = private unnamed_addr constant [30 x i8] c"an image with a lower maximum\00", align 1
@.str.3 = private unnamed_addr constant [28 x i8] c"a start function that traps\00", align 1
@.str.4 = private unnamed_addr constant [27 x i8] c"exec from the exec'd image\00", align 1
@.str.5 = private unnamed_addr constant [24 x i8] c"fork and exec in a loop\00", align 1
@.str.6 = private unnamed_addr constant [7 x i8] c"exit-0\00", align 1
@.str.7 = private unnamed_addr constant [6 x i8] c"chain\00", align 1
@.str.8 = private unnamed_addr constant [11 x i8] c"check-zero\00", align 1
@.str.9 = private unnamed_addr constant [7 x i8] c"/tmp/p\00", align 1
@.str.10 = private unnamed_addr constant [2 x i8] c"-\00", align 1
@.str.11 = private unnamed_addr constant [7 x i8] c"%s: %s\00", align 1
@.str.12 = private unnamed_addr constant [17 x i8] c"test failed: %s\0A\00", align 1
@stdout = external local_unnamed_addr constant ptr, align 4
@.str.13 = private unnamed_addr constant [19 x i8] c"copy-exec: %s: ok\0A\00", align 1
@.str.14 = private unnamed_addr constant [13 x i8] c"fresh memory\00", align 1
@.str.15 = private unnamed_addr constant [8 x i8] c"waitpid\00", align 1
@.str.16 = private unnamed_addr constant [29 x i8] c"%s: status %#x, want exit %d\00", align 1
@.str.17 = private unnamed_addr constant [6 x i8] c"clone\00", align 1
@.str.18 = private unnamed_addr constant [39 x i8] c"a lower maximum, then an exec in place\00", align 1
@.str.19 = private unnamed_addr constant [22 x i8] c"/tmp/data-past-memory\00", align 1
@__const.lower_maximum_child.argv = private unnamed_addr constant [2 x ptr] [ptr @.str.19, ptr null], align 8
@.str.20 = private unnamed_addr constant [46 x i8] c"start function trap: status %#x, want SIGSEGV\00", align 1
@.str.21 = private unnamed_addr constant [22 x i8] c"/tmp/start-trap-large\00", align 1
@__const.start_trap_child.argv = private unnamed_addr constant [2 x ptr] [ptr @.str.21, ptr null], align 8
@.str.22 = private unnamed_addr constant [11 x i8] c"exec chain\00", align 1
@.str.23 = private unnamed_addr constant [10 x i8] c"exec loop\00", align 1
@llvm.global_ctors = appending global [1 x { i32, ptr, ptr }] [{ i32, ptr, ptr } { i32 65535, ptr @test_record_main_pid, ptr null }]

; Function Attrs: nounwind
define internal void @test_record_main_pid() #0 {
  %1 = tail call i32 @getpid() #10
  store i32 %1, ptr @test_main_pid, align 4, !tbaa !3
  ret void
}

declare i32 @getpid() local_unnamed_addr #1

; Function Attrs: noreturn nounwind
define hidden noundef i32 @__main_argc_argv(i32 noundef %0, ptr noundef readonly captures(none) %1) local_unnamed_addr #2 {
  %3 = alloca [4 x ptr], align 16
  %4 = alloca [1 x ptr], align 4
  %5 = icmp sgt i32 %0, 2
  br i1 %5, label %6, label %25

6:                                                ; preds = %2
  %7 = getelementptr inbounds nuw i8, ptr %1, i32 4
  %8 = load ptr, ptr %7, align 4, !tbaa !7
  %9 = tail call i32 @strcmp(ptr noundef nonnull readonly dereferenceable(1) %8, ptr noundef nonnull dereferenceable(7) @.str.6) #10
  %10 = icmp eq i32 %9, 0
  br i1 %10, label %11, label %12

11:                                               ; preds = %6
  tail call void @_exit(i32 noundef 0) #11
  unreachable

12:                                               ; preds = %6
  %13 = tail call i32 @strcmp(ptr noundef nonnull readonly dereferenceable(1) %8, ptr noundef nonnull dereferenceable(6) @.str.7) #10
  %14 = icmp eq i32 %13, 0
  br i1 %14, label %15, label %20

15:                                               ; preds = %12
  call void @llvm.lifetime.start.p0(ptr nonnull %3) #10
  store ptr @.str.9, ptr %3, align 16, !tbaa !7
  %16 = getelementptr inbounds nuw i8, ptr %3, i32 4
  store ptr @.str.6, ptr %16, align 4, !tbaa !7
  %17 = getelementptr inbounds nuw i8, ptr %3, i32 8
  store ptr @.str.10, ptr %17, align 8, !tbaa !7
  %18 = getelementptr inbounds nuw i8, ptr %3, i32 12
  store ptr null, ptr %18, align 4, !tbaa !7
  call void @llvm.lifetime.start.p0(ptr nonnull %4) #10
  store i32 0, ptr %4, align 4
  %19 = call i32 @execve(ptr noundef nonnull @.str.9, ptr noundef nonnull %3, ptr noundef nonnull %4) #10
  call void @llvm.lifetime.end.p0(ptr nonnull %4) #10
  call void @llvm.lifetime.end.p0(ptr nonnull %3) #10
  br label %20

20:                                               ; preds = %15, %12
  %21 = call i32 @strcmp(ptr noundef nonnull readonly dereferenceable(1) %8, ptr noundef nonnull dereferenceable(11) @.str.8) #10
  %22 = icmp eq i32 %21, 0
  br i1 %22, label %23, label %24

23:                                               ; preds = %20
  call void @_exit(i32 noundef 110) #11
  unreachable

24:                                               ; preds = %20
  call void @_exit(i32 noundef 115) #11
  unreachable

25:                                               ; preds = %2
  %26 = tail call dereferenceable_or_null(65536) ptr @malloc(i32 noundef 65536) #12
  store ptr %26, ptr @stack, align 4, !tbaa !7
  %27 = icmp eq ptr %26, null
  br i1 %27, label %28, label %29

28:                                               ; preds = %25
  tail call fastcc void @test_perror(ptr noundef nonnull @.str) #13
  unreachable

29:                                               ; preds = %25
  tail call fastcc void @run(ptr noundef nonnull @.str.1, ptr noundef nonnull @fresh_memory)
  tail call fastcc void @run(ptr noundef nonnull @.str.2, ptr noundef nonnull @lower_maximum)
  tail call fastcc void @run(ptr noundef nonnull @.str.3, ptr noundef nonnull @start_trap)
  tail call fastcc void @run(ptr noundef nonnull @.str.4, ptr noundef nonnull @exec_chain)
  tail call fastcc void @run(ptr noundef nonnull @.str.5, ptr noundef nonnull @exec_loop)
  tail call fastcc void @test_pass() #13
  unreachable
}

; Function Attrs: mustprogress nofree nounwind willreturn allockind("alloc,uninitialized") allocsize(0) memory(inaccessiblemem: readwrite)
declare noalias noundef ptr @malloc(i32 noundef) local_unnamed_addr #3

; Function Attrs: noreturn nounwind
define internal fastcc void @test_perror(ptr noundef %0) unnamed_addr #2 {
  %2 = alloca [256 x i8], align 16
  call void @llvm.lifetime.start.p0(ptr nonnull %2) #10
  %3 = tail call ptr @__errno_location() #14
  %4 = load i32, ptr %3, align 4, !tbaa !3
  %5 = tail call ptr @strerror(i32 noundef %4) #10
  %6 = call i32 (ptr, i32, ptr, ...) @snprintf(ptr noundef nonnull dereferenceable(1) %2, i32 noundef 256, ptr noundef nonnull @.str.11, ptr noundef %0, ptr noundef %5) #10
  call fastcc void @test_fail(ptr noundef %2) #13
  unreachable
}

; Function Attrs: nounwind
define internal fastcc void @run(ptr noundef %0, ptr noundef readonly captures(none) %1) unnamed_addr #0 {
  tail call void %1() #10
  %3 = tail call i32 (ptr, ...) @printf(ptr noundef nonnull dereferenceable(1) @.str.13, ptr noundef %0)
  %4 = load ptr, ptr @stdout, align 4, !tbaa !10
  %5 = tail call i32 @fflush(ptr noundef %4)
  ret void
}

; Function Attrs: nounwind
define internal void @fresh_memory() #0 {
  %1 = alloca [128 x i8], align 16
  %2 = alloca i32, align 4
  %3 = load ptr, ptr @stack, align 4, !tbaa !7
  %4 = getelementptr inbounds nuw i8, ptr %3, i32 65536
  %5 = tail call i32 (ptr, ptr, i32, ptr, ...) @clone(ptr noundef nonnull @exec_child, ptr noundef nonnull %4, i32 noundef 17, ptr noundef nonnull @.str.8) #10
  %6 = icmp eq i32 %5, -1
  br i1 %6, label %7, label %8

7:                                                ; preds = %0
  tail call fastcc void @test_perror(ptr noundef nonnull @.str.17) #13
  unreachable

8:                                                ; preds = %0
  call void @llvm.lifetime.start.p0(ptr nonnull %1) #10
  call void @llvm.lifetime.start.p0(ptr nonnull %2) #10
  %9 = call i32 @waitpid(i32 noundef range(i32 0, -1) %5, ptr noundef nonnull %2, i32 noundef 0) #10
  %10 = icmp eq i32 %9, %5
  br i1 %10, label %12, label %11

11:                                               ; preds = %8
  call fastcc void @test_perror(ptr noundef nonnull @.str.15) #13
  unreachable

12:                                               ; preds = %8
  %13 = load i32, ptr %2, align 4, !tbaa !3
  %14 = and i32 %13, 65407
  %15 = icmp eq i32 %14, 0
  br i1 %15, label %18, label %16

16:                                               ; preds = %12
  %17 = call i32 (ptr, i32, ptr, ...) @snprintf(ptr noundef nonnull dereferenceable(1) %1, i32 noundef 128, ptr noundef nonnull @.str.16, ptr noundef nonnull @.str.14, i32 noundef %13, i32 noundef 0) #10
  call fastcc void @test_fail(ptr noundef %1) #13
  unreachable

18:                                               ; preds = %12
  call void @llvm.lifetime.end.p0(ptr nonnull %2) #10
  call void @llvm.lifetime.end.p0(ptr nonnull %1) #10
  ret void
}

; Function Attrs: nounwind
define internal void @lower_maximum() #0 {
  %1 = alloca [128 x i8], align 16
  %2 = alloca i32, align 4
  %3 = load ptr, ptr @stack, align 4, !tbaa !7
  %4 = getelementptr inbounds nuw i8, ptr %3, i32 65536
  %5 = tail call i32 (ptr, ptr, i32, ptr, ...) @clone(ptr noundef nonnull @lower_maximum_child, ptr noundef nonnull %4, i32 noundef 17, ptr noundef null) #10
  %6 = icmp eq i32 %5, -1
  br i1 %6, label %7, label %8

7:                                                ; preds = %0
  tail call fastcc void @test_perror(ptr noundef nonnull @.str.17) #13
  unreachable

8:                                                ; preds = %0
  call void @llvm.lifetime.start.p0(ptr nonnull %1) #10
  call void @llvm.lifetime.start.p0(ptr nonnull %2) #10
  %9 = call i32 @waitpid(i32 noundef range(i32 0, -1) %5, ptr noundef nonnull %2, i32 noundef 0) #10
  %10 = icmp eq i32 %9, %5
  br i1 %10, label %12, label %11

11:                                               ; preds = %8
  call fastcc void @test_perror(ptr noundef nonnull @.str.15) #13
  unreachable

12:                                               ; preds = %8
  %13 = load i32, ptr %2, align 4, !tbaa !3
  %14 = and i32 %13, 65407
  %15 = icmp eq i32 %14, 0
  br i1 %15, label %18, label %16

16:                                               ; preds = %12
  %17 = call i32 (ptr, i32, ptr, ...) @snprintf(ptr noundef nonnull dereferenceable(1) %1, i32 noundef 128, ptr noundef nonnull @.str.16, ptr noundef nonnull @.str.18, i32 noundef %13, i32 noundef 0) #10
  call fastcc void @test_fail(ptr noundef %1) #13
  unreachable

18:                                               ; preds = %12
  call void @llvm.lifetime.end.p0(ptr nonnull %2) #10
  call void @llvm.lifetime.end.p0(ptr nonnull %1) #10
  ret void
}

; Function Attrs: nounwind
define internal void @start_trap() #0 {
  %1 = alloca [128 x i8], align 16
  %2 = alloca i32, align 4
  call void @llvm.lifetime.start.p0(ptr nonnull %1) #10
  call void @llvm.lifetime.start.p0(ptr nonnull %2) #10
  %3 = load ptr, ptr @stack, align 4, !tbaa !7
  %4 = getelementptr inbounds nuw i8, ptr %3, i32 65536
  %5 = tail call i32 (ptr, ptr, i32, ptr, ...) @clone(ptr noundef nonnull @start_trap_child, ptr noundef nonnull %4, i32 noundef 17, ptr noundef null) #10
  %6 = icmp eq i32 %5, -1
  br i1 %6, label %7, label %8

7:                                                ; preds = %0
  tail call fastcc void @test_perror(ptr noundef nonnull @.str.17) #13
  unreachable

8:                                                ; preds = %0
  %9 = call i32 @waitpid(i32 noundef %5, ptr noundef nonnull %2, i32 noundef 0) #10
  %10 = icmp eq i32 %9, %5
  br i1 %10, label %12, label %11

11:                                               ; preds = %8
  call fastcc void @test_perror(ptr noundef nonnull @.str.15) #13
  unreachable

12:                                               ; preds = %8
  %13 = load i32, ptr %2, align 4, !tbaa !3
  %14 = and i32 %13, 65535
  %15 = add nsw i32 %14, -1
  %16 = icmp ult i32 %15, 255
  %17 = and i32 %13, 127
  %18 = icmp eq i32 %17, 11
  %19 = and i1 %18, %16
  br i1 %19, label %22, label %20

20:                                               ; preds = %12
  %21 = call i32 (ptr, i32, ptr, ...) @snprintf(ptr noundef nonnull dereferenceable(1) %1, i32 noundef 128, ptr noundef nonnull @.str.20, i32 noundef %13) #10
  call fastcc void @test_fail(ptr noundef %1) #13
  unreachable

22:                                               ; preds = %12
  call void @llvm.lifetime.end.p0(ptr nonnull %2) #10
  call void @llvm.lifetime.end.p0(ptr nonnull %1) #10
  ret void
}

; Function Attrs: nounwind
define internal void @exec_chain() #0 {
  %1 = alloca [128 x i8], align 16
  %2 = alloca i32, align 4
  %3 = load ptr, ptr @stack, align 4, !tbaa !7
  %4 = getelementptr inbounds nuw i8, ptr %3, i32 65536
  %5 = tail call i32 (ptr, ptr, i32, ptr, ...) @clone(ptr noundef nonnull @exec_child, ptr noundef nonnull %4, i32 noundef 17, ptr noundef nonnull @.str.7) #10
  %6 = icmp eq i32 %5, -1
  br i1 %6, label %7, label %8

7:                                                ; preds = %0
  tail call fastcc void @test_perror(ptr noundef nonnull @.str.17) #13
  unreachable

8:                                                ; preds = %0
  call void @llvm.lifetime.start.p0(ptr nonnull %1) #10
  call void @llvm.lifetime.start.p0(ptr nonnull %2) #10
  %9 = call i32 @waitpid(i32 noundef range(i32 0, -1) %5, ptr noundef nonnull %2, i32 noundef 0) #10
  %10 = icmp eq i32 %9, %5
  br i1 %10, label %12, label %11

11:                                               ; preds = %8
  call fastcc void @test_perror(ptr noundef nonnull @.str.15) #13
  unreachable

12:                                               ; preds = %8
  %13 = load i32, ptr %2, align 4, !tbaa !3
  %14 = and i32 %13, 65407
  %15 = icmp eq i32 %14, 0
  br i1 %15, label %18, label %16

16:                                               ; preds = %12
  %17 = call i32 (ptr, i32, ptr, ...) @snprintf(ptr noundef nonnull dereferenceable(1) %1, i32 noundef 128, ptr noundef nonnull @.str.16, ptr noundef nonnull @.str.22, i32 noundef %13, i32 noundef 0) #10
  call fastcc void @test_fail(ptr noundef %1) #13
  unreachable

18:                                               ; preds = %12
  call void @llvm.lifetime.end.p0(ptr nonnull %2) #10
  call void @llvm.lifetime.end.p0(ptr nonnull %1) #10
  ret void
}

; Function Attrs: nounwind
define internal void @exec_loop() #0 {
  %1 = alloca [128 x i8], align 16
  %2 = alloca i32, align 4
  br label %3

3:                                                ; preds = %0, %20
  %4 = phi i32 [ 0, %0 ], [ %21, %20 ]
  %5 = load ptr, ptr @stack, align 4, !tbaa !7
  %6 = getelementptr inbounds nuw i8, ptr %5, i32 65536
  %7 = call i32 (ptr, ptr, i32, ptr, ...) @clone(ptr noundef nonnull @exec_child, ptr noundef nonnull %6, i32 noundef 17, ptr noundef nonnull @.str.6) #10
  %8 = icmp eq i32 %7, -1
  br i1 %8, label %9, label %10

9:                                                ; preds = %3
  call fastcc void @test_perror(ptr noundef nonnull @.str.17) #13
  unreachable

10:                                               ; preds = %3
  call void @llvm.lifetime.start.p0(ptr nonnull %1) #10
  call void @llvm.lifetime.start.p0(ptr nonnull %2) #10
  %11 = call i32 @waitpid(i32 noundef range(i32 0, -1) %7, ptr noundef nonnull %2, i32 noundef 0) #10
  %12 = icmp eq i32 %11, %7
  br i1 %12, label %14, label %13

13:                                               ; preds = %10
  call fastcc void @test_perror(ptr noundef nonnull @.str.15) #13
  unreachable

14:                                               ; preds = %10
  %15 = load i32, ptr %2, align 4, !tbaa !3
  %16 = and i32 %15, 65407
  %17 = icmp eq i32 %16, 0
  br i1 %17, label %20, label %18

18:                                               ; preds = %14
  %19 = call i32 (ptr, i32, ptr, ...) @snprintf(ptr noundef nonnull dereferenceable(1) %1, i32 noundef 128, ptr noundef nonnull @.str.16, ptr noundef nonnull @.str.23, i32 noundef %15, i32 noundef 0) #10
  call fastcc void @test_fail(ptr noundef %1) #13
  unreachable

20:                                               ; preds = %14
  call void @llvm.lifetime.end.p0(ptr nonnull %2) #10
  call void @llvm.lifetime.end.p0(ptr nonnull %1) #10
  %21 = add nuw nsw i32 %4, 1
  %22 = icmp eq i32 %21, 50
  br i1 %22, label %23, label %3, !llvm.loop !12

23:                                               ; preds = %20
  ret void
}

; Function Attrs: noreturn nounwind
define internal fastcc void @test_pass() unnamed_addr #2 {
  %1 = tail call i32 @fflush(ptr noundef null)
  tail call void @_exit(i32 noundef 0) #11
  unreachable
}

; Function Attrs: mustprogress nocallback nofree nosync nounwind willreturn memory(argmem: readwrite)
declare void @llvm.lifetime.start.p0(ptr captures(none)) #4

; Function Attrs: mustprogress nocallback nofree nounwind willreturn memory(argmem: read)
declare i32 @strcmp(ptr noundef captures(none), ptr noundef captures(none)) local_unnamed_addr #5

; Function Attrs: noreturn
declare void @_exit(i32 noundef) local_unnamed_addr #6

; Function Attrs: nofree nounwind
define internal fastcc void @exec_self(ptr noundef %0) unnamed_addr #7 {
  %2 = alloca [4 x ptr], align 16
  %3 = alloca [1 x ptr], align 4
  call void @llvm.lifetime.start.p0(ptr nonnull %2) #10
  store ptr @.str.9, ptr %2, align 16, !tbaa !7
  %4 = getelementptr inbounds nuw i8, ptr %2, i32 4
  store ptr %0, ptr %4, align 4, !tbaa !7
  %5 = getelementptr inbounds nuw i8, ptr %2, i32 8
  store ptr @.str.10, ptr %5, align 8, !tbaa !7
  %6 = getelementptr inbounds nuw i8, ptr %2, i32 12
  store ptr null, ptr %6, align 4, !tbaa !7
  call void @llvm.lifetime.start.p0(ptr nonnull %3) #10
  store i32 0, ptr %3, align 4
  %7 = call i32 @execve(ptr noundef nonnull @.str.9, ptr noundef nonnull %2, ptr noundef nonnull %3) #10
  call void @llvm.lifetime.end.p0(ptr nonnull %3) #10
  call void @llvm.lifetime.end.p0(ptr nonnull %2) #10
  ret void
}

; Function Attrs: nofree
declare i32 @execve(ptr noundef, ptr noundef, ptr noundef) local_unnamed_addr #8

; Function Attrs: mustprogress nocallback nofree nosync nounwind willreturn memory(argmem: readwrite)
declare void @llvm.lifetime.end.p0(ptr captures(none)) #4

; Function Attrs: nofree nounwind
declare noundef i32 @snprintf(ptr noalias noundef writeonly captures(none), i32 noundef, ptr noundef readonly captures(none), ...) local_unnamed_addr #7

declare ptr @strerror(i32 noundef) local_unnamed_addr #1

; Function Attrs: mustprogress nofree nosync nounwind willreturn memory(none)
declare ptr @__errno_location() local_unnamed_addr #9

; Function Attrs: noreturn nounwind
define internal fastcc void @test_fail(ptr noundef nonnull %0) unnamed_addr #2 {
  %2 = tail call i32 (ptr, ...) @printf(ptr noundef nonnull dereferenceable(1) @.str.12, ptr noundef nonnull %0)
  %3 = load ptr, ptr @stdout, align 4, !tbaa !10
  %4 = tail call i32 @fflush(ptr noundef %3)
  %5 = load i32, ptr @test_main_pid, align 4, !tbaa !3
  %6 = icmp eq i32 %5, 0
  br i1 %6, label %13, label %7

7:                                                ; preds = %1
  %8 = tail call i32 @getpid() #10
  %9 = load i32, ptr @test_main_pid, align 4, !tbaa !3
  %10 = icmp eq i32 %8, %9
  br i1 %10, label %13, label %11

11:                                               ; preds = %7
  %12 = tail call i32 (i32, ...) @syscall(i32 noundef 129, i32 noundef %9, i32 noundef 9) #10
  br label %13

13:                                               ; preds = %11, %7, %1
  tail call void @_exit(i32 noundef 1) #11
  unreachable
}

; Function Attrs: nofree nounwind
declare noundef i32 @printf(ptr noundef readonly captures(none), ...) local_unnamed_addr #7

; Function Attrs: nofree nounwind
declare noundef i32 @fflush(ptr noundef captures(none)) local_unnamed_addr #7

declare i32 @syscall(i32 noundef, ...) local_unnamed_addr #1

; Function Attrs: noreturn nounwind
define internal noundef i32 @exec_child(ptr noundef %0) #2 {
  tail call fastcc void @exec_self(ptr noundef %0)
  tail call void @_exit(i32 noundef 127) #11
  unreachable
}

declare i32 @waitpid(i32 noundef, ptr noundef, i32 noundef) local_unnamed_addr #1

declare i32 @clone(ptr noundef, ptr noundef, i32 noundef, ptr noundef, ...) local_unnamed_addr #1

; Function Attrs: noreturn nounwind
define internal noundef i32 @lower_maximum_child(ptr readnone captures(none) %0) #2 {
  %2 = alloca [2 x ptr], align 8
  %3 = alloca [1 x ptr], align 4
  call void @llvm.lifetime.start.p0(ptr nonnull %2) #10
  %4 = load i64, ptr @__const.lower_maximum_child.argv, align 8
  store i64 %4, ptr %2, align 8
  call void @llvm.lifetime.start.p0(ptr nonnull %3) #10
  store i32 0, ptr %3, align 4
  %5 = trunc i64 %4 to i32
  %6 = inttoptr i32 %5 to ptr
  %7 = call i32 @execve(ptr noundef %6, ptr noundef nonnull %2, ptr noundef nonnull %3) #10
  %8 = tail call ptr @__errno_location() #14
  %9 = load i32, ptr %8, align 4, !tbaa !3
  switch i32 %9, label %10 [
    i32 8, label %11
    i32 12, label %11
  ]

10:                                               ; preds = %1
  call void @_exit(i32 noundef 103) #11
  unreachable

11:                                               ; preds = %1, %1
  call fastcc void @exec_self(ptr noundef nonnull @.str.6)
  call void @_exit(i32 noundef 102) #11
  unreachable
}

; Function Attrs: noreturn nounwind
define internal noundef i32 @start_trap_child(ptr readnone captures(none) %0) #2 {
  %2 = alloca [2 x ptr], align 8
  %3 = alloca [1 x ptr], align 4
  call void @llvm.lifetime.start.p0(ptr nonnull %2) #10
  %4 = load i64, ptr @__const.start_trap_child.argv, align 8
  store i64 %4, ptr %2, align 8
  call void @llvm.lifetime.start.p0(ptr nonnull %3) #10
  store i32 0, ptr %3, align 4
  %5 = trunc i64 %4 to i32
  %6 = inttoptr i32 %5 to ptr
  %7 = call i32 @execve(ptr noundef %6, ptr noundef nonnull %2, ptr noundef nonnull %3) #10
  %8 = tail call ptr @__errno_location() #14
  %9 = load i32, ptr %8, align 4, !tbaa !3
  %10 = icmp eq i32 %9, 8
  %11 = select i1 %10, i32 104, i32 105
  call void @_exit(i32 noundef %11) #11
  unreachable
}

attributes #0 = { nounwind "frame-pointer"="all" "no-trapping-math"="true" "stack-protector-buffer-size"="8" "target-cpu"="generic" "target-features"="+atomics,+bulk-memory,+bulk-memory-opt,+call-indirect-overlong,+exception-handling,+multivalue,+mutable-globals,+nontrapping-fptoint,+reference-types,+sign-ext" }
attributes #1 = { "frame-pointer"="all" "no-trapping-math"="true" "stack-protector-buffer-size"="8" "target-cpu"="generic" "target-features"="+atomics,+bulk-memory,+bulk-memory-opt,+call-indirect-overlong,+exception-handling,+multivalue,+mutable-globals,+nontrapping-fptoint,+reference-types,+sign-ext" }
attributes #2 = { noreturn nounwind "frame-pointer"="all" "no-trapping-math"="true" "stack-protector-buffer-size"="8" "target-cpu"="generic" "target-features"="+atomics,+bulk-memory,+bulk-memory-opt,+call-indirect-overlong,+exception-handling,+multivalue,+mutable-globals,+nontrapping-fptoint,+reference-types,+sign-ext" }
attributes #3 = { mustprogress nofree nounwind willreturn allockind("alloc,uninitialized") allocsize(0) memory(inaccessiblemem: readwrite) "alloc-family"="malloc" "frame-pointer"="all" "no-trapping-math"="true" "stack-protector-buffer-size"="8" "target-cpu"="generic" "target-features"="+atomics,+bulk-memory,+bulk-memory-opt,+call-indirect-overlong,+exception-handling,+multivalue,+mutable-globals,+nontrapping-fptoint,+reference-types,+sign-ext" }
attributes #4 = { mustprogress nocallback nofree nosync nounwind willreturn memory(argmem: readwrite) }
attributes #5 = { mustprogress nocallback nofree nounwind willreturn memory(argmem: read) "frame-pointer"="all" "no-trapping-math"="true" "stack-protector-buffer-size"="8" "target-cpu"="generic" "target-features"="+atomics,+bulk-memory,+bulk-memory-opt,+call-indirect-overlong,+exception-handling,+multivalue,+mutable-globals,+nontrapping-fptoint,+reference-types,+sign-ext" }
attributes #6 = { noreturn "frame-pointer"="all" "no-trapping-math"="true" "stack-protector-buffer-size"="8" "target-cpu"="generic" "target-features"="+atomics,+bulk-memory,+bulk-memory-opt,+call-indirect-overlong,+exception-handling,+multivalue,+mutable-globals,+nontrapping-fptoint,+reference-types,+sign-ext" }
attributes #7 = { nofree nounwind "frame-pointer"="all" "no-trapping-math"="true" "stack-protector-buffer-size"="8" "target-cpu"="generic" "target-features"="+atomics,+bulk-memory,+bulk-memory-opt,+call-indirect-overlong,+exception-handling,+multivalue,+mutable-globals,+nontrapping-fptoint,+reference-types,+sign-ext" }
attributes #8 = { nofree "frame-pointer"="all" "no-trapping-math"="true" "stack-protector-buffer-size"="8" "target-cpu"="generic" "target-features"="+atomics,+bulk-memory,+bulk-memory-opt,+call-indirect-overlong,+exception-handling,+multivalue,+mutable-globals,+nontrapping-fptoint,+reference-types,+sign-ext" }
attributes #9 = { mustprogress nofree nosync nounwind willreturn memory(none) "frame-pointer"="all" "no-trapping-math"="true" "stack-protector-buffer-size"="8" "target-cpu"="generic" "target-features"="+atomics,+bulk-memory,+bulk-memory-opt,+call-indirect-overlong,+exception-handling,+multivalue,+mutable-globals,+nontrapping-fptoint,+reference-types,+sign-ext" }
attributes #10 = { nounwind }
attributes #11 = { noreturn nounwind }
attributes #12 = { allocsize(0) }
attributes #13 = { noreturn }
attributes #14 = { nounwind willreturn memory(none) }

!llvm.module.flags = !{!0, !1}
!llvm.ident = !{!2}
!llvm.errno.tbaa = !{!3}

!0 = !{i32 1, !"wchar_size", i32 4}
!1 = !{i32 7, !"frame-pointer", i32 2}
!2 = !{!"clang version 22.1.8"}
!3 = !{!4, !4, i64 0}
!4 = !{!"int", !5, i64 0}
!5 = !{!"omnipotent char", !6, i64 0}
!6 = !{!"Simple C/C++ TBAA"}
!7 = !{!8, !8, i64 0}
!8 = !{!"p1 omnipotent char", !9, i64 0}
!9 = !{!"any pointer", !5, i64 0}
!10 = !{!11, !11, i64 0}
!11 = !{!"p1 _ZTS8_IO_FILE", !9, i64 0}
!12 = distinct !{!12, !13}
!13 = !{!"llvm.loop.mustprogress"}
