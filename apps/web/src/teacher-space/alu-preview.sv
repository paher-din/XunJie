// Teacher preview fixture for the published four-bit experiment.
module alu(input logic [3:0] A, B, input logic M, input logic [1:0] S,
           input logic Cin, output logic [3:0] F, output logic Cout);
  always_comb begin
    Cout = 0;
    case ({M, S})
      3'b000: F = ~A;
      3'b001: F = A & B;
      3'b010: F = A | B;
      3'b011: F = A ^ B;
      3'b100: {Cout, F} = {1'b0, A} + {1'b0, B} + Cin;
      default: F = 0;
    endcase
  end
endmodule
