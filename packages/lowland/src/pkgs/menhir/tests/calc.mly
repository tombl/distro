%token <int> INT
%token PLUS TIMES LPAREN RPAREN EOF
%left PLUS
%left TIMES
%start <int> main
%type <int> expr
%%
main: e = expr; EOF { e }
expr:
  | n = INT { n }
  | LPAREN; e = expr; RPAREN { e }
  | a = expr; PLUS; b = expr { a + b }
  | a = expr; TIMES; b = expr { a * b }
