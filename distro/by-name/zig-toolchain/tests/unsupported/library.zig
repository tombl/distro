// error: undefined functions:.*some_library.some_function
extern "some_library" fn some_function() void;

pub fn main() void {
    some_function();
}
