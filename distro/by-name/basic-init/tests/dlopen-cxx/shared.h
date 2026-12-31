#pragma once

#include <stdexcept>

struct ProgramError : std::runtime_error {
	explicit ProgramError(int code);
	~ProgramError() override;

	int code;
};

extern "C" void program_throw(int code);
