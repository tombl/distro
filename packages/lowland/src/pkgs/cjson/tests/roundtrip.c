/* SPDX-License-Identifier: MIT */
#include <cjson/cJSON.h>
#include <stdio.h>
#include <stdlib.h>

/* Changes a document and prints it. */
int main(void)
{
	cJSON *root = cJSON_Parse("{\"name\": \"caf\\u00e9\", \"sizes\": [1, 2.5, null]}");
	if (!root)
		return 1;
	cJSON_AddItemToArray(cJSON_GetObjectItemCaseSensitive(root, "sizes"), cJSON_CreateTrue());
	char *text = cJSON_PrintUnformatted(root);
	if (!text)
		return 2;
	puts(text);
	free(text);
	cJSON_Delete(root);
	return 0;
}
