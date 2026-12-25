// error: undefined functions:.*env.no_such_function
extern "c" fn no_such_function() void;

pub fn main() void {
    no_such_function();
}
